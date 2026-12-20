/* Fail-closed encrypted storage boundary for planner state. Not wired into index.html. */
(function (root) {
  "use strict";

  const FORMAT = "my-planner-encrypted-planner-data";
  const VERSION = 1;

  function createStorageBoundary(options) {
    const deps = options || {};
    const crypto = deps.crypto || root.MyPlannerE2EE;
    if (!crypto || typeof crypto.encryptPlannerState !== "function" ||
        typeof crypto.decryptPlannerState !== "function") {
      throw new Error("Planner encryption helpers are unavailable.");
    }
    if (typeof deps.getKey !== "function") throw new Error("A device-key provider is required.");

    function assertAccountId(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }

    async function seal(accountId, state) {
      assertAccountId(accountId);
      if (!state || typeof state !== "object" || Array.isArray(state)) {
        throw new Error("Planner state must be an object.");
      }
      const key = await deps.getKey(accountId);
      if (!key) throw new Error("Planner data is locked; no encrypted write was made.");
      const envelope = await crypto.encryptPlannerState(key, accountId, state);
      if (!envelope || typeof envelope !== "object") throw new Error("Planner encryption returned no envelope.");
      return Object.freeze({ format: FORMAT, version: VERSION, accountId, envelope });
    }

    async function open(accountId, record) {
      assertAccountId(accountId);
      if (!record || record.format !== FORMAT || record.version !== VERSION ||
          record.accountId !== accountId || !record.envelope) {
        throw new Error("Unsupported, plaintext, or wrong-account planner record.");
      }
      const key = await deps.getKey(accountId);
      if (!key) throw new Error("Planner data is locked; encrypted data cannot be opened.");
      return crypto.decryptPlannerState(key, accountId, record.envelope);
    }

    return Object.freeze({
      sealForCloud: seal,
      openFromCloud: open,
      sealForLocalCache: seal,
      openFromLocalCache: open,
      isEncryptedRecord(record) {
        return !!record && record.format === FORMAT && record.version === VERSION &&
          typeof record.accountId === "string" && !!record.envelope;
      }
    });
  }

  root.MyPlannerE2EEStorage = Object.freeze({ createStorageBoundary, format: FORMAT, version: VERSION });
})(typeof window !== "undefined" ? window : globalThis);
