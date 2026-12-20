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
            !pending.recoveryEnvelope || typeof pending.recoveryCode !== "string" ||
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
        recoveryEnvelope: pending.recoveryEnvelope
      });
      if (!current(ticket, id)) return snapshot();
      const saved = await deps.readEnvelopes(id);
      if (!current(ticket, id)) return snapshot();
      const expected = {
        passwordEnvelope: pending.passwordEnvelope,
        recoveryEnvelope: pending.recoveryEnvelope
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

    function getConfirmationChallenge() {
      if (status !== "awaiting-recovery-confirmation" || !recoveryCode || !challenge) {
        throw new Error("Recovery confirmation is not available.");
      }
      return Object.freeze(challenge.slice());
    }

    function confirmRecoverySaved(answer) {
      if (status !== "awaiting-recovery-confirmation" || !recoveryCode || !challenge) {
        throw new Error("Recovery confirmation is not available.");
      }
      const expected = challenge.map(index => recoveryCode[index]).join("");
      if (typeof answer !== "string" || answer !== expected) {
        throw new Error("Recovery confirmation did not match.");
      }
      recoveryCode = null;
      challenge = null;
      pending = null;
      deviceKeyStored = false;
      status = "ready";
      error = null;
      return snapshot();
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
      snapshot, inspect, startSetup, resumeSetup, getConfirmationChallenge,
      confirmRecoverySaved, recover, lock, signOut: lock
    });
  }

  root.MyPlannerE2EERecoveryFlow = Object.freeze({ createRecoveryFlow });
})(typeof window !== "undefined" ? window : globalThis);
