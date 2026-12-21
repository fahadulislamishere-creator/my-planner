const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Date, JSON, encodeURIComponent, Promise };
sandbox.window = sandbox;
for (const file of [
  "e2ee-auth-gate.js", "e2ee-session.js", "e2ee-storage-boundary.js",
  "e2ee-planner-adapter.js", "e2ee-supabase-repository.js", "e2ee-app-controller.js"
]) vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file });

function fixture() {
  const deviceKeys = new Map();
  const stored = new Map();
  const cloudCipher = new Map();
  let sequence = 0;
  let cloud = null;
  const key = { extractable: false, algorithm: { name: "AES-GCM", length: 256 } };
  const crypto = {
    async loadDeviceKey(id) { return deviceKeys.get(id) || null; },
    async storeDeviceKey(id, value) { deviceKeys.set(id, value); },
    async openPasswordKeyEnvelope(password, id, envelope) {
      if (password !== "correct" || envelope.accountId !== id) throw new Error("Invalid password");
      return key;
    },
    async encryptPlannerState(dataKey, id, state) {
      const cipher = "cipher-" + (++sequence);
      cloudCipher.set(cipher, JSON.parse(JSON.stringify(state)));
      return { format: "my-planner-e2ee", version: 1, iv: "aXY=", ciphertext: "Y2lwaGVy" + sequence };
    },
    async decryptPlannerState(dataKey, id, envelope) {
      const match = [...cloudCipher.values()][Number(envelope.ciphertext.slice(-1)) - 1];
      if (!match) throw new Error("Unknown ciphertext");
      return JSON.parse(JSON.stringify(match));
    }
  };
  const keyRow = {
    user_id: "acct-a", password_envelope: { accountId: "acct-a" },
    recovery_envelope: { ok: true }, pending_recovery_key_envelope: null,
    setup_status: "confirmed", envelope_version: 1, updated_at: "2026-01-01T00:00:00.000Z"
  };
  const db = {
    auth: { getUser: async () => ({ data: { user: { id: "acct-a" } }, error: null }) },
    from(table) {
      assert.ok(["planner_e2ee_keys", "planner_data"].includes(table));
      let account = null, version = null, updated = null, inserted = null;
      const q = {
        select() { return q; },
        eq(k, v) { if (k === "user_id") account = v; if (k === "updated_at") version = v; return q; },
        maybeSingle() {
          if (table === "planner_e2ee_keys") return Promise.resolve({ data: keyRow.user_id === account ? keyRow : null, error: null });
          if (updated) {
            if (!cloud || cloud.user_id !== account || cloud.updated_at !== version) return Promise.resolve({ data: null, error: null });
            cloud = { ...cloud, ...updated };
            return Promise.resolve({ data: cloud, error: null });
          }
          if (inserted) {
            cloud = inserted;
            return Promise.resolve({ data: cloud, error: null });
          }
          return Promise.resolve({ data: cloud && cloud.user_id === account ? cloud : null, error: null });
        },
        update(v) { updated = v; return q; },
        insert(v) { inserted = v; return q; }
      };
      return q;
    }
  };
  const storage = {
    getItem(k) { return stored.has(k) ? stored.get(k) : null; },
    setItem(k, v) { stored.set(k, v); }
  };
  let received = null;
  const app = sandbox.MyPlannerE2EEApp.createAppController({
    db, crypto, argon2id: async () => new Uint8Array(32), storage,
    onUnlocked: async (id, data) => { received = { id, data }; }
  });
  return { app, crypto, storage, stored, cloudCipher, get received() { return received; } };
}

test("app controller refuses planner reads and writes before unlock", async () => {
  const f = fixture();
  await assert.rejects(() => f.app.saveLocal("acct-a", { tasks: [] }), /Unlock this account/);
  await assert.rejects(() => f.app.saveCloud("acct-a", { tasks: [] }, null), /Unlock this account/);
  const state = await f.app.restore("acct-a");
  assert.equal(state.status, "locked");
  assert.equal(state.reason, "password-required");
});

test("unlock gates data handoff and saves encrypted local and cloud records", async () => {
  const f = fixture();
  const result = await f.app.unlock("acct-a", "correct");
  assert.equal(result.status, "unlocked");
  assert.equal(f.received.id, "acct-a");
  assert.equal(f.received.data.localState, null);
  const planner = { tasks: [{ title: "secret task" }] };
  await f.app.saveLocal("acct-a", planner);
  assert.equal([...f.stored.values()][0].includes("secret task"), false);
  const cloud = await f.app.saveCloud("acct-a", planner, null);
  assert.equal(cloud.saved, true);
  assert.equal([...f.cloudCipher.values()].some(x => JSON.stringify(x).includes("secret task")), true);
});

test("legacy accounts with no key envelope remain locked", async () => {
  const f = fixture();
  const db = { auth: { getUser: async () => ({ data: { user: { id: "legacy" } }, error: null }) }, from() { return { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: null, error: null }) }; } };
  const app = sandbox.MyPlannerE2EEApp.createAppController({
    db, crypto: f.crypto, argon2id: async () => new Uint8Array(32), storage: f.storage,
    onUnlocked: async () => { throw new Error("must not load"); }
  });
  const state = await app.unlock("legacy", "correct");
  assert.equal(state.status, "error");
  assert.match(state.error, /no E2EE setup/);
});

test("account switch locks previous account before another account can save", async () => {
  const f = fixture();
  await f.app.unlock("acct-a", "correct");
  await assert.rejects(() => f.app.saveLocal("acct-b", { tasks: [] }), /Unlock this account/);
  f.app.lock();
  await assert.rejects(() => f.app.saveLocal("acct-a", { tasks: [] }), /Unlock this account/);
});


test("cloud reload remains unlock-gated and returns the current encrypted record as planner state", async () => {
  const f = fixture();
  await assert.rejects(() => f.app.loadCloud("acct-a"), /Unlock this account/);
  await f.app.unlock("acct-a", "correct");
  const planner = { tasks: [{ title: "latest remote edit" }] };
  const saved = await f.app.saveCloud("acct-a", planner, null);
  assert.equal(saved.saved, true);
  const loaded = await f.app.loadCloud("acct-a");
  assert.deepEqual(loaded.state, planner);
  assert.equal(loaded.updatedAt, saved.updatedAt);
});


test("stale password unlock cannot reactivate an account after a rapid account switch", async () => {
  const f = fixture();
  let release;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  f.crypto.openPasswordKeyEnvelope = async () => {
    started();
    await new Promise(resolve => { release = resolve; });
    return { extractable: false, algorithm: { name: "AES-GCM", length: 256 } };
  };
  const pendingUnlock = f.app.unlock("acct-a", "correct");
  await start;
  const switched = await f.app.restore("acct-b");
  assert.equal(switched.status, "locked");
  release();
  const stale = await pendingUnlock;
  assert.equal(stale.userId, "acct-b");
  assert.notEqual(stale.status, "unlocked");
  await assert.rejects(() => f.app.saveLocal("acct-a", { tasks: [] }), /Unlock this account/);
});

test("locking during an in-flight password unlock prevents late key activation", async () => {
  const f = fixture();
  let release;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  f.crypto.openPasswordKeyEnvelope = async () => {
    started();
    await new Promise(resolve => { release = resolve; });
    return { extractable: false, algorithm: { name: "AES-GCM", length: 256 } };
  };
  const pendingUnlock = f.app.unlock("acct-a", "correct");
  await start;
  f.app.lock();
  release();
  const result = await pendingUnlock;
  assert.equal(result.status, "locked");
  assert.equal(result.userId, null);
  await assert.rejects(() => f.app.saveLocal("acct-a", { tasks: [] }), /Unlock this account/);
});
