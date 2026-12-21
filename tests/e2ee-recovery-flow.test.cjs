const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

let randomCounter = 0;
const sandbox = { Object, Error, Promise, Math, JSON, Uint32Array,
  crypto: { getRandomValues(values) { for (let i = 0; i < values.length; i++) values[i] = ++randomCounter * 7919; return values; } }
};
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-recovery-flow.js", "utf8"), sandbox);
const createRecoveryFlow = sandbox.MyPlannerE2EERecoveryFlow.createRecoveryFlow;

function fixture() {
  const server = new Map();
  const devices = new Map();
  let createCount = 0, confirmCount = 0, failSave = false, failReadBack = false, failStore = false, failConfirm = false, failAfterConfirmReadBack = false;
  const setup = id => ({
    deviceKey: { account: id, secret: "non-extractable-test-key" },
    passwordEnvelope: { account: id, type: "password", nonce: "p1" },
    recoveryEnvelope: { account: id, type: "recovery", nonce: "r1" },
    pendingRecoveryKeyEnvelope: { account: id, type: "pending-recovery", nonce: "pr1" },
    recoveryCode: "ABCDEFGH12345678"
  });
  const flow = createRecoveryFlow({
    readEnvelopes: async id => {
      const row = server.get(id) || null;
      if (failAfterConfirmReadBack === "throw-on-next-read") { failAfterConfirmReadBack = false; throw new Error("temporary read-back outage"); }
      if (row && failReadBack) { failReadBack = false; return { passwordEnvelope: {}, recoveryEnvelope: {} }; }
      return row;
    },
    hasDeviceKey: async id => devices.has(id),
    createSetup: async id => { createCount++; return setup(id); },
    storeDeviceKey: async (id, key) => {
      if (failStore) { failStore = false; throw new Error("device storage unavailable"); }
      devices.set(id, key);
    },
    saveEnvelopes: async (id, row) => {
      if (failSave) { failSave = false; throw new Error("offline"); }
      server.set(id, row);
    },
    verifyPlannerData: async (id, key) => {
      if (!key || key.account !== id) throw new Error("Planner verification failed");
      return true;
    },
    loadDeviceKey: async id => devices.get(id) || null,
    openPendingRecoveryCode: async (id, password, envelope) => {
      if (password !== "password" || !envelope || envelope.account !== id) throw new Error("Wrong password or pending envelope");
      return "ABCDEFGH12345678";
    },
    confirmSetup: async (id, expectedEnvelope) => {
      confirmCount++;
      if (failConfirm) { failConfirm = false; throw new Error("confirmation write failed"); }
      const row = server.get(id);
      if (!row || JSON.stringify(row.pendingRecoveryKeyEnvelope) !== JSON.stringify(expectedEnvelope) || row.setupStatus !== "pending") {
        throw new Error("stale pending setup");
      }
      server.set(id, { ...row, setupStatus: "confirmed", pendingRecoveryKeyEnvelope: null });
      if (failAfterConfirmReadBack) failAfterConfirmReadBack = "throw-on-next-read";
    },
    recoverWithCode: async (id, code, envelope) => {
      if (code !== "VALID-RECOVERY-CODE" || envelope.account !== id) throw new Error("Wrong code");
      return { account: id, secret: "recovered-key" };
    }
  });
  return {
    flow, server, devices, failConfirm() { failConfirm = true; },
    get createCount() { return createCount; }, get confirmCount() { return confirmCount; },
    failAfterConfirmReadBack() { failAfterConfirmReadBack = true; },
    failSave() { failSave = true; }, failReadBack() { failReadBack = true; }, failStore() { failStore = true; }
  };
}

test("new setup cannot sync before envelope read-back and recovery confirmation", async () => {
  const f = fixture();
  const result = await f.flow.startSetup("user-a", "password");
  assert.equal(result.status, "awaiting-recovery-confirmation");
  assert.equal(result.canSync, false);
  assert.equal(f.server.has("user-a"), true);
  const positions = f.flow.getConfirmationChallenge();
  const code = "ABCDEFGH12345678";
  assert.equal(positions.length, 2);
  assert.notEqual(positions[0], positions[1]);
  assert.ok(positions.every(i => Number.isInteger(i) && i >= 0 && i < code.length));
  const answer = positions.map(i => code[i]).join("");
  await assert.rejects(() => f.flow.confirmRecoverySaved("wrong"), /did not match/);
  assert.equal((await f.flow.confirmRecoverySaved(answer)).canSync, true);
  assert.equal(f.flow.snapshot().recoveryCodeVisible, false);
});

test("existing envelope is never replaced with a newly generated key", async () => {
  const f = fixture();
  f.server.set("user-a", { passwordEnvelope: { old: true }, recoveryEnvelope: { old: true } });
  const result = await f.flow.startSetup("user-a", "password");
  assert.equal(result.status, "existing-envelope");
  assert.equal(f.createCount, 0);
  assert.equal(f.server.get("user-a").passwordEnvelope.old, true);
});

test("orphaned device key blocks automatic key regeneration", async () => {
  const f = fixture();
  f.devices.set("user-a", { account: "user-a" });
  const result = await f.flow.startSetup("user-a", "password");
  assert.equal(result.status, "orphaned-device-key");
  assert.equal(f.createCount, 0);
});

test("failed envelope save remains incomplete and resumes same setup without regenerating", async () => {
  const f = fixture();
  f.failSave();
  const failed = await f.flow.startSetup("user-a", "password");
  assert.equal(failed.status, "setup-incomplete");
  assert.equal(failed.canSync, false);
  assert.equal(f.createCount, 1);
  const resumed = await f.flow.resumeSetup();
  assert.equal(resumed.status, "awaiting-recovery-confirmation");
  assert.equal(f.createCount, 1);
});

test("read-back mismatch blocks sync", async () => {
  const f = fixture();
  f.failReadBack();
  const result = await f.flow.startSetup("user-a", "password");
  assert.equal(result.status, "setup-incomplete");
  assert.equal(result.canSync, false);
});

test("wrong recovery code leaves session locked and does not overwrite envelopes", async () => {
  const f = fixture();
  const row = { passwordEnvelope: { account: "user-a" }, recoveryEnvelope: { account: "user-a" } };
  f.server.set("user-a", row);
  const result = await f.flow.recover("user-a", "wrong",);
  assert.equal(result.status, "locked");
  assert.equal(result.canSync, false);
  assert.equal(f.server.get("user-a"), row);
});

test("valid recovery verifies planner data before enabling sync", async () => {
  const f = fixture();
  f.server.set("user-a", { passwordEnvelope: {}, recoveryEnvelope: { account: "user-a" } });
  const result = await f.flow.recover("user-a", "VALID-RECOVERY-CODE");
  assert.equal(result.status, "ready");
  assert.equal(result.canSync, true);
  assert.equal(f.devices.get("user-a").secret, "recovered-key");
});

test("account switch/sign-out clears visible recovery code and invalidates pending work", async () => {
  const f = fixture();
  await f.flow.startSetup("user-a", "password");
  assert.equal(f.flow.snapshot().recoveryCodeVisible, true);
  f.flow.signOut();
  assert.equal(f.flow.snapshot().recoveryCodeVisible, false);
  assert.equal(f.flow.snapshot().accountId, null);
  assert.throws(() => f.flow.getConfirmationChallenge(), /not available/);
  const next = await f.flow.inspect("user-b");
  assert.equal(next.accountId, "user-b");
  assert.equal(next.recoveryCodeVisible, false);
});

test("missing recovery envelope does not create a replacement key", async () => {
  const f = fixture();
  const result = await f.flow.recover("user-a", "anything");
  assert.equal(result.status, "missing-envelope");
  assert.equal(f.createCount, 0);
});

test("failed device-key storage is retried before envelope persistence can enable sync", async () => {
  const f = fixture();
  f.failStore();
  const failed = await f.flow.startSetup("user-a", "password");
  assert.equal(failed.status, "setup-incomplete");
  assert.equal(f.server.has("user-a"), false);
  const resumed = await f.flow.resumeSetup();
  assert.equal(resumed.status, "awaiting-recovery-confirmation");
  assert.equal(f.devices.has("user-a"), true);
  assert.equal(resumed.canSync, false);
});

test("late setup creation for a signed-out account cannot erase the next account setup", async () => {
  const server = new Map(), devices = new Map();
  let resolveOld;
  const flow = createRecoveryFlow({
    readEnvelopes: async id => server.get(id) || null,
    hasDeviceKey: async id => devices.has(id),
    createSetup: async id => id === "old" ? new Promise(resolve => { resolveOld = resolve; }) : ({
      deviceKey: { account: id }, passwordEnvelope: { account: id, type: "p" },
      recoveryEnvelope: { account: id, type: "r" }, pendingRecoveryKeyEnvelope: { account: id, type: "pr" }, recoveryCode: "1234567890"
    }),
    storeDeviceKey: async (id, key) => devices.set(id, key),
    saveEnvelopes: async (id, row) => server.set(id, row),
    verifyPlannerData: async (id, key) => { if (key.account !== id) throw new Error("wrong account"); },
    confirmSetup: async (id, expectedEnvelope) => {
      const row = server.get(id);
      if (!row || JSON.stringify(row.pendingRecoveryKeyEnvelope) !== JSON.stringify(expectedEnvelope)) throw new Error("stale setup");
      server.set(id, { ...row, setupStatus: "confirmed", pendingRecoveryKeyEnvelope: null });
    },
    recoverWithCode: async () => { throw new Error("not used"); }
  });
  const oldAttempt = flow.startSetup("old", "pw");
  await new Promise(resolve => setImmediate(resolve));
  const current = await flow.startSetup("current", "pw");
  assert.equal(current.status, "awaiting-recovery-confirmation");
  resolveOld({
    deviceKey: { account: "old" }, passwordEnvelope: { account: "old" },
    recoveryEnvelope: { account: "old" }, pendingRecoveryKeyEnvelope: { account: "old" }, recoveryCode: "OLDRECOVERY"
  });
  await oldAttempt;
  assert.equal(flow.snapshot().accountId, "current");
  assert.equal(flow.snapshot().recoveryCodeVisible, true);
  const code = "1234567890";
  const challenge = flow.getConfirmationChallenge();
  const answer = challenge.map(index => code[index]).join("");
  assert.equal((await flow.confirmRecoverySaved(answer)).canSync, true);
});

test("reload resumes the same pending setup with password and existing device key", async () => {
  const f = fixture();
  const first = await f.flow.startSetup("user-a", "password");
  assert.equal(first.status, "awaiting-recovery-confirmation");
  const saved = f.server.get("user-a");
  assert.equal(saved.setupStatus, "pending");
  assert.ok(saved.pendingRecoveryKeyEnvelope);
  f.flow.lock();
  const inspected = await f.flow.inspect("user-a");
  assert.equal(inspected.status, "pending-setup-resume-available");
  const resumed = await f.flow.resumeAfterReload("user-a", "password");
  assert.equal(resumed.status, "awaiting-recovery-confirmation");
  assert.equal(resumed.recoveryCodeVisible, true);
  assert.equal(f.createCount, 1);
  const challenge = f.flow.getConfirmationChallenge();
  const code = "ABCDEFGH12345678";
  const answer = challenge.map(i => code[i]).join("");
  const ready = await f.flow.confirmRecoverySaved(answer);
  assert.equal(ready.canSync, true);
  assert.equal(f.server.get("user-a").setupStatus, "confirmed");
  assert.equal(f.server.get("user-a").pendingRecoveryKeyEnvelope, null);
});

test("wrong password cannot resume pending setup or enable sync", async () => {
  const f = fixture();
  await f.flow.startSetup("user-a", "password");
  f.flow.lock();
  const result = await f.flow.resumeAfterReload("user-a", "wrong");
  assert.equal(result.status, "locked");
  assert.equal(result.canSync, false);
  assert.equal(f.server.get("user-a").setupStatus, "pending");
  assert.equal(f.createCount, 1);
});

test("missing local device key fails closed during reload resume", async () => {
  const f = fixture();
  await f.flow.startSetup("user-a", "password");
  f.devices.delete("user-a");
  f.flow.lock();
  const result = await f.flow.resumeAfterReload("user-a", "password");
  assert.equal(result.status, "orphaned-device-key");
  assert.equal(result.canSync, false);
  assert.equal(f.createCount, 1);
});

test("server confirmation failure keeps sync disabled and recovery confirmation available", async () => {
  const f = fixture();
  await f.flow.startSetup("user-a", "password");
  f.failConfirm();
  const challenge = f.flow.getConfirmationChallenge();
  const answer = challenge.map(i => "ABCDEFGH12345678"[i]).join("");
  const result = await f.flow.confirmRecoverySaved(answer);
  assert.equal(result.status, "awaiting-recovery-confirmation");
  assert.equal(result.canSync, false);
  assert.equal(f.server.get("user-a").setupStatus, "pending");
});

test("confirmation retry completes when the server committed but read-back failed", async () => {
  const f = fixture();
  await f.flow.startSetup("user-a", "password");
  f.failAfterConfirmReadBack();
  const challenge = f.flow.getConfirmationChallenge();
  const answer = challenge.map(i => "ABCDEFGH12345678"[i]).join("");
  const first = await f.flow.confirmRecoverySaved(answer);
  assert.equal(first.status, "awaiting-recovery-confirmation");
  assert.equal(first.canSync, false);
  assert.equal(f.server.get("user-a").setupStatus, "confirmed");
  assert.equal(f.confirmCount, 1);
  const retry = await f.flow.confirmRecoverySaved(answer);
  assert.equal(retry.status, "ready");
  assert.equal(retry.canSync, true);
  assert.equal(f.confirmCount, 1, "retry must not repeat the server compare-and-set");
});
