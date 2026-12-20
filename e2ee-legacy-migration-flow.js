/* Explicit legacy-to-E2EE migration coordinator.
 * Preparation is read-only. Commit requires an explicit confirmation and writes
 * only the verified encrypted candidate through an injected destination adapter.
 * Legacy plaintext is never deleted or modified by this module.
 */
(function (root) {
  "use strict";

  function createLegacyMigrationFlow(options) {
    const deps = options || {};
    const backup = deps.backup || root.MyPlannerE2EEBackup;
    const migration = deps.migration || root.MyPlannerE2EEMigration;
    if (!backup || typeof backup.parseBackupText !== "function" ||
        !migration || typeof migration.createMigrationPlanner !== "function") {
      throw new Error("Backup validation and migration preparation modules are required.");
    }
    if (typeof deps.getKey !== "function" || typeof deps.writeEncrypted !== "function") {
      throw new Error("A device-key provider and encrypted destination writer are required.");
    }

    const planner = migration.createMigrationPlanner({ crypto: deps.crypto, getKey: deps.getKey });
    let pending = null;
    let committing = false;

    function assertAccount(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }

    function preview(accountId, backupText, source) {
      assertAccount(accountId);
      const parsed = backup.parseBackupText(backupText);
      if (!source || !["local", "cloud"].includes(source.kind) ||
          typeof source.backupId !== "string" || !source.backupId.trim()) {
        throw new Error("A valid source and unique backup reference are required.");
      }
      return Object.freeze({
        valid: true,
        accountId,
        source: source.kind,
        backupId: source.backupId,
        exportedAt: parsed.exportedAt,
        taskCount: parsed.data.tasks.length,
        encrypted: false,
        writesPerformed: false
      });
    }

    async function prepare(accountId, backupText, legacySnapshot, source) {
      assertAccount(accountId);
      if (pending || committing) throw new Error("A migration is already awaiting confirmation.");
      const parsed = backup.parseBackupText(backupText);
      if (!source || typeof source.backupId !== "string" || !source.backupId.trim()) {
        throw new Error("A unique backup reference is required.");
      }
      const candidate = await planner.prepare(accountId, legacySnapshot, {
        kind: source.kind,
        backupId: source.backupId,
        backupPayload: parsed
      });
      pending = Object.freeze({ accountId, backupId: source.backupId, candidate });
      return Object.freeze({
        ready: true,
        accountId,
        source: candidate.source.kind,
        backupId: candidate.source.backupId,
        encrypted: true,
        verified: true
      });
    }

    async function commit(accountId, explicitConfirmation) {
      assertAccount(accountId);
      if (explicitConfirmation !== true) {
        throw new Error("Explicit confirmation is required before encrypted migration is saved.");
      }
      if (!pending || pending.accountId !== accountId) {
        throw new Error("No verified migration is awaiting confirmation for this account.");
      }
      if (committing) throw new Error("Migration commit is already in progress.");
      committing = true;
      try {
        const verified = await planner.verifyCandidate(accountId, pending.candidate, pending.backupId);
        if (!verified.verified) throw new Error("Migration candidate verification failed.");
        const result = await deps.writeEncrypted(accountId, pending.candidate.envelope, {
          source: pending.candidate.source.kind,
          backupId: pending.backupId
        });
        if (!result || result.saved !== true) {
          throw new Error("Encrypted migration destination did not confirm the save; legacy data was left untouched.");
        }
        pending = null;
        return Object.freeze({ saved: true, encrypted: true, legacyDataPreserved: true });
      } finally {
        committing = false;
      }
    }

    function cancel(accountId) {
      assertAccount(accountId);
      if (pending && pending.accountId !== accountId) {
        throw new Error("Cannot cancel another account's pending migration.");
      }
      if (committing) throw new Error("Cannot cancel while encrypted migration is being committed.");
      pending = null;
      return Object.freeze({ cancelled: true, legacyDataPreserved: true });
    }

    function snapshot() {
      return Object.freeze({
        awaitingConfirmation: !!pending,
        accountId: pending ? pending.accountId : null,
        backupId: pending ? pending.backupId : null,
        committing
      });
    }

    return Object.freeze({ preview, prepare, commit, cancel, snapshot });
  }

  root.MyPlannerE2EELegacyMigration = Object.freeze({ createLegacyMigrationFlow });
})(typeof window !== "undefined" ? window : globalThis);
