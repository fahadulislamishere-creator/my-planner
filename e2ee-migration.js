/* Non-destructive legacy-data migration preparation. Never writes or deletes source records. */
(function (root) {
  "use strict";

  const FORMAT = "my-planner-e2ee-migration-candidate";
  const VERSION = 1;

  function canonical(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  }

  function createMigrationPlanner(options) {
    const deps = options || {};
    const crypto = deps.crypto || root.MyPlannerE2EE;
    if (!crypto || typeof crypto.encryptPlannerState !== "function" ||
        typeof crypto.decryptPlannerState !== "function") {
      throw new Error("Planner encryption helpers are unavailable.");
    }
    if (typeof deps.getKey !== "function") throw new Error("A device-key provider is required.");

    function assertAccount(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }

    async function prepare(accountId, legacySnapshot, source) {
      assertAccount(accountId);
      if (!legacySnapshot || typeof legacySnapshot !== "object" || Array.isArray(legacySnapshot)) {
        throw new Error("Legacy planner snapshot must be an object.");
      }
      if (!source || !["local", "cloud"].includes(source.kind) ||
          typeof source.backupId !== "string" || !source.backupId.trim() ||
          !source.backupPayload || source.backupPayload.format !== "my-planner-backup" ||
          source.backupPayload.version !== 1 || !source.backupPayload.data ||
          canonical(source.backupPayload.data) !== canonical(legacySnapshot)) {
        throw new Error("A matching, validated My Planner backup is required.");
      }
      const key = await deps.getKey(accountId);
      if (!key) throw new Error("Account is locked; migration candidate was not created.");
      const encrypted = await crypto.encryptPlannerState(key, accountId, legacySnapshot);
      const readback = await crypto.decryptPlannerState(key, accountId, encrypted);
      if (canonical(readback) !== canonical(legacySnapshot)) {
        throw new Error("Encrypted migration read-back does not match the legacy snapshot.");
      }
      return Object.freeze({
        format: FORMAT,
        version: VERSION,
        accountId,
        source: Object.freeze({ kind: source.kind, backupId: source.backupId }),
        verified: true,
        envelope: encrypted
      });
    }

    async function verifyCandidate(accountId, candidate, expectedBackupId) {
      assertAccount(accountId);
      if (!candidate || candidate.format !== FORMAT || candidate.version !== VERSION ||
          candidate.accountId !== accountId || candidate.verified !== true ||
          !candidate.source || candidate.source.backupId !== expectedBackupId ||
          !candidate.envelope) {
        throw new Error("Migration candidate or backup reference is invalid.");
      }
      const key = await deps.getKey(accountId);
      if (!key) throw new Error("Account is locked; migration candidate cannot be verified.");
      const plaintext = await crypto.decryptPlannerState(key, accountId, candidate.envelope);
      return Object.freeze({ verified: true, source: candidate.source.kind, snapshot: plaintext });
    }

    return Object.freeze({ prepare, verifyCandidate });
  }

  root.MyPlannerE2EEMigration = Object.freeze({
    createMigrationPlanner,
    format: FORMAT,
    version: VERSION
  });
})(typeof window !== "undefined" ? window : globalThis);
