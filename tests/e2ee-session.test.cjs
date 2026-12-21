const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let lastPageHideHandler = null;
const sandbox = { Uint8Array, Object, Error, Promise, AbortController,
  addEventListener(type, handler) { if (type === "pagehide") lastPageHideHandler = handler; },
  removeEventListener(type, handler) { if (type === "pagehide" && lastPageHideHandler === handler) lastPageHideHandler = null; }
};
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-session.js", "utf8"), sandbox, { filename: "e2ee-session.js" });
const createSessionController = sandbox.MyPlannerE2EESession.createSessionController;

function makeCrypto() {
  const keys = new Map();
  let pendingLoad;
  let pendingOpen;
  let lastKdfSignal = null;
  const key = () => ({ type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 } });
  return {
    keys, setPendingLoad(p) { pendingLoad = p; }, setPendingOpen(p) { pendingOpen = p; },
    getLastKdfSignal() { return lastKdfSignal; },
    createDataKeyMaterial: () => new Uint8Array(32).fill(7),
    createPasswordKeyEnvelope: async (password, id, raw) => {
      assert.equal(password, "pw");
      assert.equal(raw.every(x => x === 7), true);
      return { wrappedFor: id };
    },
    importDataKey: async () => key(),
    openPasswordKeyEnvelope: async (password, id, envelope, argon2id, signal) => {
      lastKdfSignal = signal || null;
      if (pendingOpen) return pendingOpen;
      if (password !== "pw" || envelope.wrappedFor !== id) throw new Error("Unlock failed.");
      return key();
    },
    storeDeviceKey: async (id, k) => { keys.set(id, k); },
    loadDeviceKey: async id => { if (pendingLoad) { const pending = pendingLoad; pendingLoad = null; return pending; } return keys.get(id) || null; }
  };
}

test("restores a device key or leaves the account locked when none exists", async () => {
  const crypto = makeCrypto();
  const session = createSessionController({ crypto });
  assert.equal((await session.restore("account-a")).status, "locked");
  const key = { type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 } };
  crypto.keys.set("account-a", key);
  assert.equal((await session.restore("account-a")).status, "unlocked");
  assert.equal(session.getKey(), key);
});

test("initializes an account, stores only the non-extractable device key, and zeroizes raw key bytes", async () => {
  const crypto = makeCrypto();
  let rawReference;
  const original = crypto.createDataKeyMaterial;
  crypto.createDataKeyMaterial = () => (rawReference = original());
  const session = createSessionController({ crypto, argon2id: async () => new Uint8Array(32), kdfParams: {} });
  const result = await session.initialize("account-a", "pw");
  assert.equal(result.session.status, "unlocked");
  assert.deepEqual(result.passwordEnvelope, { wrappedFor: "account-a" });
  assert.equal(crypto.keys.get("account-a").extractable, false);
  assert.equal(rawReference.every(x => x === 0), true);
  assert.equal(session.getKey(), crypto.keys.get("account-a"));
});

test("password unlock is account-bound and persists the device key", async () => {
  const crypto = makeCrypto();
  const session = createSessionController({ crypto, argon2id: async () => new Uint8Array(32) });
  const result = await session.unlock("account-a", "pw", { wrappedFor: "account-a" });
  assert.equal(result.status, "unlocked");
  assert.equal(crypto.keys.has("account-a"), true);
  await assert.rejects(() => session.unlock("account-b", "pw", { wrappedFor: "account-a" }), /Unlock failed/);
  assert.equal(session.snapshot().status, "error");
  assert.throws(() => session.getKey(), /locked/);
});

test("sign-out clears the in-memory key and account identity", async () => {
  const crypto = makeCrypto();
  const session = createSessionController({ crypto });
  await session.restore("account-a");
  const locked = session.signOut();
  assert.equal(locked.status, "locked");
  assert.equal(locked.userId, null);
  assert.throws(() => session.getKey(), /locked/);
});

test("a late device-key read cannot unlock a different account", async () => {
  const crypto = makeCrypto();
  let resolveLoad;
  crypto.setPendingLoad(new Promise(resolve => { resolveLoad = resolve; }));
  const session = createSessionController({ crypto });
  const first = session.restore("account-a");
  await Promise.resolve();
  const second = session.restore("account-b");
  resolveLoad({ type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 } });
  await first;
  const current = await second;
  assert.equal(current.userId, "account-b");
  assert.equal(current.status, "locked");
  assert.throws(() => session.getKey(), /locked/);
});

test("sign-out during password derivation prevents late unlock", async () => {
  const crypto = makeCrypto();
  let resolveOpen;
  crypto.setPendingOpen(new Promise(resolve => { resolveOpen = resolve; }));
  const session = createSessionController({ crypto, argon2id: async () => new Uint8Array(32) });
  const pending = session.unlock("account-a", "pw", { wrappedFor: "account-a" });
  await Promise.resolve();
  const signal = crypto.getLastKdfSignal();
  assert.equal(signal.aborted, false);
  session.signOut();
  assert.equal(signal.aborted, true);
  resolveOpen({ type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 } });
  await pending;
  assert.equal(session.snapshot().status, "locked");
  assert.equal(crypto.keys.has("account-a"), false);
  assert.throws(() => session.getKey(), /locked/);
});

test("rejects invalid account identifiers before starting a session", async () => {
  const session = createSessionController({ crypto: makeCrypto() });
  await assert.rejects(() => session.restore(" "));
  assert.equal(session.snapshot().status, "locked");
});


test("switching accounts aborts the previous KDF and ignores its late result", async () => {
  const crypto = makeCrypto();
  let resolveFirst;
  let firstSignal;
  let calls = 0;
  crypto.openPasswordKeyEnvelope = async (_password, id, _envelope, _provider, signal) => {
    calls += 1;
    if (id === "account-a") {
      firstSignal = signal;
      return new Promise(resolve => { resolveFirst = resolve; });
    }
    return { type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 }, account: id };
  };
  const session = createSessionController({ crypto, argon2id: async () => new Uint8Array(32) });
  const first = session.unlock("account-a", "pw", { wrappedFor: "account-a" });
  await Promise.resolve();
  const second = await session.unlock("account-b", "pw", { wrappedFor: "account-b" });
  assert.equal(firstSignal.aborted, true);
  assert.equal(second.userId, "account-b");
  assert.equal(second.status, "unlocked");
  resolveFirst({ type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 }, account: "account-a" });
  await first;
  assert.equal(session.snapshot().userId, "account-b");
  assert.equal(session.snapshot().status, "unlocked");
  assert.equal(session.getKey().account, "account-b");
  assert.equal(calls, 2);
});

test("invalid account operation does not cancel a valid active KDF", async () => {
  const crypto = makeCrypto();
  let signal;
  let resolveOpen;
  crypto.openPasswordKeyEnvelope = async (_password, _id, _envelope, _provider, receivedSignal) => {
    signal = receivedSignal;
    return new Promise(resolve => { resolveOpen = resolve; });
  };
  const session = createSessionController({ crypto, argon2id: async () => new Uint8Array(32) });
  const pending = session.unlock("account-a", "pw", { wrappedFor: "account-a" });
  await Promise.resolve();
  await assert.rejects(() => session.unlock(" ", "pw", {}), /valid account identity/);
  assert.equal(signal.aborted, false);
  resolveOpen({ type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 } });
  assert.equal((await pending).status, "unlocked");
});


test("page exit cancels an active KDF and clears the session", async () => {
  const crypto = makeCrypto();
  let resolveOpen;
  crypto.setPendingOpen(new Promise(resolve => { resolveOpen = resolve; }));
  const session = createSessionController({ crypto, argon2id: async () => new Uint8Array(32) });
  const pending = session.unlock("account-a", "pw", { wrappedFor: "account-a" });
  await Promise.resolve();
  const signal = crypto.getLastKdfSignal();
  assert.equal(signal.aborted, false);
  assert.equal(typeof lastPageHideHandler, "function");
  lastPageHideHandler();
  assert.equal(signal.aborted, true);
  assert.equal(session.snapshot().status, "locked");
  resolveOpen({ type: "secret", extractable: false, algorithm: { name: "AES-GCM", length: 256 } });
  await pending;
  assert.equal(session.snapshot().userId, null);
  assert.throws(() => session.getKey(), /locked/);
});

test("disposing a session removes its page-exit listener and locks it", async () => {
  const session = createSessionController({ crypto: makeCrypto() });
  await session.restore("account-a");
  session.dispose();
  assert.equal(session.snapshot().status, "locked");
  assert.equal(lastPageHideHandler, null);
});
