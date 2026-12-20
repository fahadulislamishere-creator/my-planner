/* Concrete recovery-flow adapter joining WebCrypto, IndexedDB and the RLS repository.
 * No sync is enabled here; the recovery state machine controls that decision.
 */
(function (root) {
  "use strict";

  function createRecoveryController(options) {
    const deps = options || {};
    const crypto = deps.crypto || root.MyPlannerE2EE;
    const repository = deps.repository;
    const argon2id = deps.argon2id;
    const kdfParams = deps.kdfParams;
    if (!crypto || !repository || typeof argon2id !== "function" || !kdfParams) {
      throw new Error("Crypto, repository, Argon2id and KDF parameters are required.");
    }
    const flow = root.MyPlannerE2EERecoveryFlow;
    if (!flow || typeof flow.createRecoveryFlow !== "function") {
      throw new Error("Recovery state machine is unavailable.");
    }

    const controller = flow.createRecoveryFlow({
      readEnvelopes: id => repository.read(id),
      hasDeviceKey: async id => !!(await crypto.loadDeviceKey(id)),
      createSetup: async (id, password) => {
        const rawDataKey = crypto.createDataKeyMaterial();
        const rawRecoveryKey = crypto.createRecoveryKeyMaterial();
        try {
          const deviceKey = await crypto.importDataKey(rawDataKey);
          const passwordEnvelope = await crypto.createPasswordKeyEnvelope(password, id, rawDataKey, argon2id, kdfParams);
          const recoveryEnvelope = await crypto.createRecoveryKeyEnvelope(id, rawDataKey, rawRecoveryKey);
          const pendingRecoveryKeyEnvelope = await crypto.createPendingRecoveryKeyEnvelope(password, id, rawRecoveryKey, argon2id, kdfParams);
          return {
            deviceKey, passwordEnvelope, recoveryEnvelope, pendingRecoveryKeyEnvelope,
            recoveryCode: crypto.exportRecoveryKeyCode(rawRecoveryKey)
          };
        } finally {
          rawDataKey.fill(0);
          rawRecoveryKey.fill(0);
        }
      },
      storeDeviceKey: (id, key) => crypto.storeDeviceKey(id, key),
      saveEnvelopes: async (id, row) => {
        const saved = await repository.insertIfAbsent(id, row);
        if (!saved) throw new Error("E2EE setup already exists; refusing to replace it.");
        return saved;
      },
      verifyPlannerData: async (id, key) => {
        const probe = { tasks: [], e2eeVerification: "my-planner-key-check" };
        const encrypted = await crypto.encryptPlannerState(key, id, probe);
        const opened = await crypto.decryptPlannerState(key, id, encrypted);
        if (opened.e2eeVerification !== probe.e2eeVerification || !Array.isArray(opened.tasks)) {
          throw new Error("Planner key verification failed.");
        }
        return true;
      },
      recoverWithCode: async (id, code, envelope) => {
        const raw = crypto.importRecoveryKeyCode(code);
        try { return await crypto.openRecoveryKeyEnvelope(id, raw, envelope); }
        finally { raw.fill(0); }
      },
      loadDeviceKey: id => crypto.loadDeviceKey(id),
      openPendingRecoveryCode: async (id, password, envelope) => {
        const raw = await crypto.openPendingRecoveryKeyEnvelope(password, id, envelope, argon2id);
        try { return crypto.exportRecoveryKeyCode(raw); }
        finally { raw.fill(0); }
      },
      confirmSetup: (id, pendingEnvelope) => repository.confirmPending(id, pendingEnvelope)
    });

    return Object.freeze({
      snapshot: controller.snapshot,
      inspect: controller.inspect,
      startSetup: controller.startSetup,
      resumeSetup: controller.resumeSetup,
      resumeAfterReload: controller.resumeAfterReload,
      getRecoveryCode: controller.getRecoveryCode,\n      getConfirmationChallenge: controller.getConfirmationChallenge,
      confirmRecoverySaved: controller.confirmRecoverySaved,
      recover: controller.recover,
      lock: controller.lock,
      signOut: controller.signOut
    });
  }

  root.MyPlannerE2EERecoveryController = Object.freeze({ createRecoveryController });
})(typeof window !== "undefined" ? window : globalThis);
