const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Promise, Math, JSON, Uint32Array, crypto: { getRandomValues(a) { a[0] = 1; a[1] = 3; return a; } } };
sandbox.window = sandbox;
for (const file of ["e2ee-recovery-flow.js", "e2ee-recovery-controller.js"]) {
  vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file });
}

test("recovery controller validates required dependencies", () => {
  assert.throws(
    () => sandbox.MyPlannerE2EERecoveryController.createRecoveryController({}),
    /Crypto, repository, Argon2id and KDF parameters are required/
  );
});

test("recovery controller exposes only the recovery state-machine operations", () => {
  const crypto = {
    loadDeviceKey: async () => null,
    createDataKeyMaterial: () => new Uint8Array(32),
    createRecoveryKeyMaterial: () => new Uint8Array(32),
    importDataKey: async () => ({ extractable: false }),
    createPasswordKeyEnvelope: async () => ({}),
    createRecoveryKeyEnvelope: async () => ({}),
    createPendingRecoveryKeyEnvelope: async () => ({}),
    exportRecoveryKeyCode: () => "RECOVERY-CODE",
    encryptPlannerState: async () => ({}),
    decryptPlannerState: async () => ({ tasks: [], e2eeVerification: "my-planner-key-check" }),
    importRecoveryKeyCode: () => new Uint8Array(32),
    openRecoveryKeyEnvelope: async () => ({}),
    openPendingRecoveryKeyEnvelope: async () => new Uint8Array(32),
    storeDeviceKey: async () => {}
  };
  const repository = {
    read: async () => null,
    insertIfAbsent: async () => true,
    confirmPending: async () => true
  };
  const controller = sandbox.MyPlannerE2EERecoveryController.createRecoveryController({
    crypto, repository, argon2id: async () => new Uint8Array(32), kdfParams: { name: "argon2id", version: 19, memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32 }
  });
  for (const method of [
    "snapshot", "inspect", "startSetup", "resumeSetup", "resumeAfterReload",
    "getRecoveryCode", "getConfirmationChallenge", "confirmRecoverySaved", "recover", "lock", "signOut"
  ]) assert.equal(typeof controller[method], "function", method);
  assert.equal(Object.isFrozen(controller), true);
});

test("recovery adapter zeroes temporary raw key material after setup creation", async () => {
  const rawData = new Uint8Array(32).fill(7);
  const rawRecovery = new Uint8Array(32).fill(9);
  let exportedCode = null;
  const crypto = {
    loadDeviceKey: async () => null,
    createDataKeyMaterial: () => rawData,
    createRecoveryKeyMaterial: () => rawRecovery,
    importDataKey: async () => ({ extractable: false }),
    createPasswordKeyEnvelope: async () => ({}),
    createRecoveryKeyEnvelope: async () => ({}),
    createPendingRecoveryKeyEnvelope: async () => ({}),
    exportRecoveryKeyCode: bytes => { exportedCode = bytes.some(value => value !== 0); return "RECOVERY-CODE"; },
    encryptPlannerState: async () => ({}),
    decryptPlannerState: async () => ({ tasks: [], e2eeVerification: "my-planner-key-check" }),
    importRecoveryKeyCode: () => new Uint8Array(32),
    openRecoveryKeyEnvelope: async () => ({}),
    openPendingRecoveryKeyEnvelope: async () => new Uint8Array(32),
    storeDeviceKey: async () => {}
  };
  let row = null;
  const repository = {
    read: async () => row,
    insertIfAbsent: async (_id, value) => { if (row) return false; row = value; return true; },
    confirmPending: async () => { row = { ...row, setupStatus: "confirmed", pendingRecoveryKeyEnvelope: null }; return true; }
  };
  const controller = sandbox.MyPlannerE2EERecoveryController.createRecoveryController({
    crypto, repository, argon2id: async () => new Uint8Array(32),
    kdfParams: { name: "argon2id", version: 19, memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32 }
  });
  const result = await controller.startSetup("acct-test", "password");
  assert.equal(result.status, "awaiting-recovery-confirmation");
  assert.equal(result.canSync, false);
  assert.equal(rawData.every(value => value === 0), true);
  assert.equal(rawRecovery.every(value => value === 0), true);
});

test("recovery setup requires the recovery-code challenge before enabling readiness", async () => {
  const rawData = new Uint8Array(32).fill(5);
  const rawRecovery = new Uint8Array(32).fill(8);
  let row = null;
  let confirmCalls = 0;
  const crypto = {
    loadDeviceKey: async () => null,
    createDataKeyMaterial: () => rawData,
    createRecoveryKeyMaterial: () => rawRecovery,
    importDataKey: async () => ({ extractable: false }),
    createPasswordKeyEnvelope: async () => ({ password: "wrapped" }),
    createRecoveryKeyEnvelope: async () => ({ recovery: "wrapped" }),
    createPendingRecoveryKeyEnvelope: async () => ({ pending: "wrapped" }),
    exportRecoveryKeyCode: () => "RECOVERY-CODE",
    encryptPlannerState: async () => ({ ciphertext: "probe" }),
    decryptPlannerState: async () => ({ tasks: [], e2eeVerification: "my-planner-key-check" }),
    importRecoveryKeyCode: () => new Uint8Array(32),
    openRecoveryKeyEnvelope: async () => ({}),
    openPendingRecoveryKeyEnvelope: async () => new Uint8Array(32),
    storeDeviceKey: async () => {}
  };
  const repository = {
    read: async () => row,
    insertIfAbsent: async (_id, value) => {
      if (row) return false;
      row = { ...value };
      return true;
    },
    confirmPending: async (_id, envelope) => {
      confirmCalls += 1;
      assert.deepEqual({ ...envelope }, { pending: "wrapped" });
      row = { ...row, setupStatus: "confirmed", pendingRecoveryKeyEnvelope: null };
      return true;
    }
  };
  const controller = sandbox.MyPlannerE2EERecoveryController.createRecoveryController({
    crypto, repository, argon2id: async () => new Uint8Array(32),
    kdfParams: { name: "argon2id", version: 19, memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32 }
  });
  const pending = await controller.startSetup("acct-confirm", "password");
  assert.equal(pending.status, "awaiting-recovery-confirmation");
  assert.equal(pending.canSync, false);
  const challenge = controller.getConfirmationChallenge();
  assert.deepEqual(Array.from(challenge), [1, 4]);
  await assert.rejects(() => controller.confirmRecoverySaved("NO"), /did not match/);
  assert.equal(confirmCalls, 0);
  assert.equal(controller.snapshot().status, "awaiting-recovery-confirmation");
  const ready = await controller.confirmRecoverySaved("EV");
  assert.equal(ready.status, "ready");
  assert.equal(ready.canSync, true);
  assert.equal(confirmCalls, 1);
  assert.equal(row.setupStatus, "confirmed");
  assert.equal(row.pendingRecoveryKeyEnvelope, null);
  assert.equal(controller.snapshot().recoveryCodeVisible, false);\n  assert.throws(() => controller.getRecoveryCode(), /not available/);
  assert.equal(rawData.every(value => value === 0), true);
  assert.equal(rawRecovery.every(value => value === 0), true);
});
