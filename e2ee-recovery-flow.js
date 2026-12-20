/* Recovery setup state machine. Adapters own crypto, IndexedDB and network I/O. */
(function (root) {
  "use strict";

  function createRecoveryFlow(options) {
    const deps = options || {};
    for (const name of ["readEnvelopes", "hasDeviceKey", "createSetup", "storeDeviceKey",
      "saveEnvelopes", "verifyPlannerData", "recoverWithCode"]) {
      if (typeof deps[name] !== "function") throw new Error("Missing recovery adapter: " + name);
    }
    let status = "locked";
    let accountId = null;
    let pending = null;
    let deviceKeyStored = false;
    let recoveryCode = null;
    let challenge = null;
    let error = null;
    let generation = 0;
    const canResumeAfterReload = [deps.loadDeviceKey, deps.openPendingRecoveryCode, deps.confirmSetup].every(fn => typeof fn === "function");

    const snapshot = () => Object.freeze({
      status, accountId, canSync: status === "ready", recoveryCodeVisible: !!recoveryCode,
      error
    });
    const current = (ticket, id) => generation === ticket && accountId === id;
    const validId = id => {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    };
    function reset(id) {
      validId(id);
      generation += 1;
      accountId = id;
      status = "checking";
      pending = null;
      deviceKeyStored = false;
      recoveryCode = null;
      challenge = null;
      error = null;
      return generation;
    }
    function fail(ticket, id, cause, nextStatus) {
      if (current(ticket, id)) {
        status = nextStatus || "locked";
        error = "Recovery setup could not be completed. Your data has not been overwritten.";
      }
      return snapshot();
    }
    function equalJson(a, b) {
      return JSON.stringify(a) === JSON.stringify(b);
    }
    function createChallenge(code) {
      if (!root.crypto || typeof root.crypto.getRandomValues !== "function" || code.length < 4) {
        throw new Error("Secure recovery confirmation is unavailable.");
      }
      const values = new Uint32Array(2);
      root.crypto.getRandomValues(values);
      const first = values[0] % code.length;
      let second = values[1] % (code.length - 1);
      if (second >= first) second += 1;
      return [first, second];
    }

    async function inspect(id) {
      const ticket = reset(id);
      try {
        const envelopes = await deps.readEnvelopes(id);
        if (!current(ticket, id)) return snapshot();
        if (envelopes && envelopes.setupStatus === "pending" && envelopes.pendingRecoveryKeyEnvelope) {
          status = "pending-setup-resume-available";
          return snapshot();
        }
        if (envelopes) {
          status = "existing-envelope";
          return snapshot();
        }
        if (await deps.hasDeviceKey(id)) {
          if (!current(ticket, id)) return snapshot();
          status = "orphaned-device-key";
          error = "A device key exists without a server envelope. Automatic key generation is blocked.";
          return snapshot();
        }
        status = "new-account";
        return snapshot();
      } catch (cause) {
        return fail(ticket, id, cause);
      }
    }

    async function startSetup(id, password) {
      const ticket = reset(id);
      try {
        const existing = await deps.readEnvelopes(id);
        if (!current(ticket, id)) return snapshot();
        if (existing) {
          status = "existing-envelope";
          return snapshot();
        }
        if (await deps.hasDeviceKey(id)) {
          if (!current(ticket, id)) return snapshot();
          status = "orphaned-device-key";
          error = "A device key exists without a server envelope. Automatic key generation is blocked.";
          return snapshot();
        }
        const created = await deps.createSetup(id, password);
        if (!current(ticket, id)) return snapshot();
        pending = created;
        if (!pending || !pending.deviceKey || !pending.passwordEnvelope ||
            !pending.recoveryEnvelope || !pending.pendingRecoveryKeyEnvelope || typeof pending.recoveryCode !== "string" ||
            pending.recoveryCode.length < 4) throw new Error("Incomplete setup material.");
        await ensureDeviceKeyStored(ticket, id);
        if (!current(ticket, id)) return snapshot();
        await persistPending(ticket, id);
        return snapshot();
      } catch (cause) {
        return fail(ticket, id, cause, pending ? "setup-incomplete" : "locked");
      }
    }

    async function ensureDeviceKeyStored(ticket, id) {
      if (!pending || !current(ticket, id)) return snapshot();
      if (!deviceKeyStored) {
        await deps.storeDeviceKey(id, pending.deviceKey);
        if (!current(ticket, id)) return snapshot();
        deviceKeyStored = true;
      }
      return snapshot();
    }

    async function persistPending(ticket, id) {
      if (!pending || !current(ticket, id)) return snapshot();
      await ensureDeviceKeyStored(ticket, id);
      if (!current(ticket, id)) return snapshot();
      await deps.saveEnvelopes(id, {
        passwordEnvelope: pending.passwordEnvelope,
        recoveryEnvelope: pending.recoveryEnvelope,
        pendingRecoveryKeyEnvelope: pending.pendingRecoveryKeyEnvelope,
        setupStatus: "pending"
      });
      if (!current(ticket, id)) return snapshot();
      const saved = await deps.readEnvelopes(id);
      if (!current(ticket, id)) return snapshot();
      const expected = {
        passwordEnvelope: pending.passwordEnvelope,
        recoveryEnvelope: pending.recoveryEnvelope,
        pendingRecoveryKeyEnvelope: pending.pendingRecoveryKeyEnvelope,
        setupStatus: "pending"
      };
      if (!saved || !equalJson(saved, expected)) throw new Error("Envelope read-back did not match.");
      await deps.verifyPlannerData(id, pending.deviceKey);
      if (!current(ticket, id)) return snapshot();
      recoveryCode = pending.recoveryCode;
      challenge = createChallenge(recoveryCode);
      status = "awaiting-recovery-confirmation";
      error = null;
      return snapshot();
    }

    async function resumeSetup() {
      if (!accountId || !pending || status !== "setup-incomplete") {
        throw new Error("There is no in-memory setup to resume.");
      }
      const ticket = generation;
      const id = accountId;
      try {
        await persistPending(ticket, id);
        return snapshot();
      } catch (cause) {
        return fail(ticket, id, cause, "setup-incomplete");
      }
    }

    async function resumeAfterReload(id, password) {
      if (!canResumeAfterReload) throw new Error("Safe setup resume adapters are unavailable.");
      const ticket = reset(id);
      try {
        const envelopes = await deps.readEnvelopes(id);
        if (!current(ticket, id)) return snapshot();
        if (!envelopes || envelopes.setupStatus !== "pending" || !envelopes.pendingRecoveryKeyEnvelope ||
            !envelopes.passwordEnvelope || !envelopes.recoveryEnvelope) {
          status = "existing-envelope";
          error = "No resumable pending setup was found. No replacement key was created.";
          return snapshot();
        }
        const deviceKey = await deps.loadDeviceKey(id);
        if (!current(ticket, id)) return snapshot();
        if (!deviceKey) {
          status = "orphaned-device-key";
          error = "The local device key is missing. Setup cannot be resumed safely on this device.";
          return snapshot();
        }
        const reconstructedCode = await deps.openPendingRecoveryCode(id, password, envelopes.pendingRecoveryKeyEnvelope);
        if (!current(ticket, id)) return snapshot();
        if (typeof reconstructedCode !== "string" || reconstructedCode.length < 4) throw new Error("Pending recovery key could not be reconstructed.");
        await deps.verifyPlannerData(id, deviceKey);
        if (!current(ticket, id)) return snapshot();
        pending = { deviceKey, passwordEnvelope: envelopes.passwordEnvelope,
          recoveryEnvelope: envelopes.recoveryEnvelope,
          pendingRecoveryKeyEnvelope: envelopes.pendingRecoveryKeyEnvelope, recoveryCode: reconstructedCode };
        deviceKeyStored = true;
        recoveryCode = pending.recoveryCode;
        challenge = createChallenge(recoveryCode);
        status = "awaiting-recovery-confirmation";
        error = null;
        return snapshot();
      } catch (cause) {
        return fail(ticket, id, cause, "locked");
      }
    }

    function getRecoveryCode() {\n      if (status !== "awaiting-recovery-confirmation" || !recoveryCode || !pending) {\n        throw new Error("Recovery code is not available.");\n      }\n      return recoveryCode;\n    }\n\n    function getConfirmationChallenge() {
      if (status !== "awaiting-recovery-confirmation" || !recoveryCode || !challenge) {
        throw new Error("Recovery confirmation is not available.");
      }
      return Object.freeze(challenge.slice());
    }

    async function confirmRecoverySaved(answer) {
      if (status !== "awaiting-recovery-confirmation" || !recoveryCode || !challenge || !pending) {
        throw new Error("Recovery confirmation is not available.");
      }
      const expected = challenge.map(index => recoveryCode[index]).join("");
      if (typeof answer !== "string" || answer !== expected) throw new Error("Recovery confirmation did not match.");
      if (typeof deps.confirmSetup !== "function") throw new Error("Atomic server confirmation is unavailable; sync remains locked.");
      const ticket = generation, id = accountId;
      try {
        // Read first so a retry can finish safely if the previous compare-and-set
        // committed but its response/read-back was lost.
        let serverState = await deps.readEnvelopes(id);
        if (!current(ticket, id)) return snapshot();
        const matchesSetup = row => row &&
          equalJson(row.passwordEnvelope, pending.passwordEnvelope) &&
          equalJson(row.recoveryEnvelope, pending.recoveryEnvelope);
        if (!matchesSetup(serverState)) throw new Error("Server setup no longer matches this pending setup.");
        if (serverState.setupStatus === "pending" &&
            equalJson(serverState.pendingRecoveryKeyEnvelope, pending.pendingRecoveryKeyEnvelope)) {
          await deps.confirmSetup(id, pending.pendingRecoveryKeyEnvelope);
          if (!current(ticket, id)) return snapshot();
          serverState = await deps.readEnvelopes(id);
          if (!current(ticket, id)) return snapshot();
        }
        if (!matchesSetup(serverState) || serverState.setupStatus !== "confirmed" ||
            serverState.pendingRecoveryKeyEnvelope != null) {
          throw new Error("Server setup confirmation could not be verified.");
        }
        recoveryCode = null; challenge = null; pending = null; deviceKeyStored = false;
        status = "ready"; error = null;
        return snapshot();
      } catch (cause) { return fail(ticket, id, cause, "awaiting-recovery-confirmation"); }
    }

    async function recover(id, code) {
      const ticket = reset(id);
      try {
        const envelopes = await deps.readEnvelopes(id);
        if (!current(ticket, id)) return snapshot();
        if (!envelopes || !envelopes.recoveryEnvelope) {
          status = "missing-envelope";
          error = "No recovery envelope was found. No replacement key was created.";
          return snapshot();
        }
        const key = await deps.recoverWithCode(id, code, envelopes.recoveryEnvelope);
        if (!current(ticket, id)) return snapshot();
        // Prove that the recovered key decrypts the planner before persisting it locally.
        await deps.verifyPlannerData(id, key);
        if (!current(ticket, id)) return snapshot();
        await deps.storeDeviceKey(id, key);
        if (!current(ticket, id)) return snapshot();
        status = "ready";
        error = null;
        return snapshot();
      } catch (cause) {
        return fail(ticket, id, cause, "locked");
      }
    }

    function lock() {
      generation += 1;
      accountId = null;
      pending = null;
      deviceKeyStored = false;
      recoveryCode = null;
      challenge = null;
      error = null;
      status = "locked";
      return snapshot();
    }

    return Object.freeze({
      snapshot, inspect, startSetup, resumeSetup, resumeAfterReload, getRecoveryCode, getConfirmationChallenge,
      confirmRecoverySaved, recover, lock, signOut: lock
    });
  }

  root.MyPlannerE2EERecoveryFlow = Object.freeze({ createRecoveryFlow });
})(typeof window !== "undefined" ? window : globalThis);
