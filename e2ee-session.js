/* My Planner E2EE session lifecycle — isolated from application auth/data flows.
 * Passwords are accepted only as call arguments and are never retained.
 */
(function (root) {
  "use strict";

  function createSessionController(options) {
    if (!options || !options.crypto) throw new Error("E2EE crypto primitives are required.");
    const crypto = options.crypto;
    const argon2id = options.argon2id;
    const kdfParams = options.kdfParams;
    let status = "locked";
    let userId = null;
    let dataKey = null;
    let error = null;
    let generation = 0;
    let kdfAbortController = null;

    function snapshot() {
      return Object.freeze({ status, userId, error });
    }
    function isCurrent(ticket, accountId) {
      return ticket === generation && userId === accountId;
    }
    function cancelKdf() {
      if (kdfAbortController) {
        kdfAbortController.abort();
        kdfAbortController = null;
      }
    }
    function createKdfSignal() {
      if (typeof root.AbortController !== "function") return undefined;
      kdfAbortController = new root.AbortController();
      return kdfAbortController.signal;
    }
    function clearKdf(ticket) {
      if (ticket === generation) kdfAbortController = null;
    }
    function begin(accountId, nextStatus) {
      if (typeof accountId !== "string" || !accountId.trim() || accountId.length > 256) {
        throw new Error("A valid account identity is required.");
      }
      cancelKdf();
      generation += 1;
      userId = accountId;
      dataKey = null;
      error = null;
      status = nextStatus;
      return generation;
    }
    function fail(ticket, accountId, cause) {
      if (isCurrent(ticket, accountId)) {
        status = "error";
        dataKey = null;
        error = cause && cause.message ? cause.message : "E2EE operation failed.";
      }
      throw cause;
    }

    async function restore(accountId) {
      const ticket = begin(accountId, "restoring");
      try {
        const key = await crypto.loadDeviceKey(accountId);
        if (!isCurrent(ticket, accountId)) return snapshot();
        if (!key) {
          status = "locked";
          return snapshot();
        }
        if (key.extractable !== false || key.algorithm?.name !== "AES-GCM" ||
            key.algorithm?.length !== 256) {
          throw new Error("Stored device key failed session validation.");
        }
        dataKey = key;
        status = "unlocked";
        return snapshot();
      } catch (cause) {
        return fail(ticket, accountId, cause);
      }
    }

    async function unlock(accountId, password, passwordEnvelope) {
      const ticket = begin(accountId, "unlocking");
      const signal = createKdfSignal();
      try {
        const key = await crypto.openPasswordKeyEnvelope(
          password, accountId, passwordEnvelope, argon2id, signal
        );
        clearKdf(ticket);
        if (!isCurrent(ticket, accountId)) return snapshot();
        if (!key || key.extractable !== false) {
          throw new Error("Password unlock did not produce a non-extractable key.");
        }
        await crypto.storeDeviceKey(accountId, key);
        if (!isCurrent(ticket, accountId)) return snapshot();
        dataKey = key;
        status = "unlocked";
        return snapshot();
      } catch (cause) {
        return fail(ticket, accountId, cause);
      }
    }

    async function initialize(accountId, password) {
      const ticket = begin(accountId, "unlocking");
      const signal = createKdfSignal();
      let rawKey = null;
      try {
        rawKey = crypto.createDataKeyMaterial();
        const passwordEnvelope = await crypto.createPasswordKeyEnvelope(
          password, accountId, rawKey, argon2id, kdfParams, signal
        );
        clearKdf(ticket);
        const key = await crypto.importDataKey(rawKey);
        if (!isCurrent(ticket, accountId)) return { session: snapshot(), passwordEnvelope: null };
        if (!key || key.extractable !== false) {
          throw new Error("New account key is not non-extractable.");
        }
        await crypto.storeDeviceKey(accountId, key);
        if (!isCurrent(ticket, accountId)) return { session: snapshot(), passwordEnvelope: null };
        dataKey = key;
        status = "unlocked";
        return { session: snapshot(), passwordEnvelope };
      } catch (cause) {
        return fail(ticket, accountId, cause);
      } finally {
        if (rawKey && typeof rawKey.fill === "function") rawKey.fill(0);
      }
    }

    function lock() {
      cancelKdf();
      generation += 1;
      dataKey = null;
      userId = null;
      error = null;
      status = "locked";
      return snapshot();
    }

    function getKey() {
      if (status !== "unlocked" || !dataKey) throw new Error("Planner session is locked.");
      return dataKey;
    }

    // A full document/page exit must not leave an in-flight password KDF alive.
    // SPA route changes should call lock() explicitly from their navigation guard.
    function onPageHide() {
      lock();
    }
    if (typeof root.addEventListener === "function") {
      root.addEventListener("pagehide", onPageHide);
    }
    function dispose() {
      lock();
      if (typeof root.removeEventListener === "function") {
        root.removeEventListener("pagehide", onPageHide);
      }
    }

    return Object.freeze({ snapshot, restore, unlock, initialize, lock, signOut: lock, getKey, dispose });
  }

  root.MyPlannerE2EESession = Object.freeze({ createSessionController });
})(typeof window !== "undefined" ? window : globalThis);
