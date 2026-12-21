/* Transactional cloud migration coordinator. All cloud mutations are injected CAS operations. */
(function (root) {
  "use strict";
  function canonical(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  }
  function createCloudMigration(options) {
    const deps = options || {}, migration = deps.migration || root.MyPlannerE2EEMigration;
    if (!migration || typeof migration.createMigrationPlanner !== "function") throw new Error("The verified E2EE migration planner is required.");
    ["readCloud", "writeEncryptedCAS", "restoreLegacyCAS", "preserveBackup"].forEach(k => {
      if (typeof deps[k] !== "function") throw new Error("A " + k + " adapter is required.");
    });
    const planner = migration.createMigrationPlanner({ crypto: deps.crypto, getKey: deps.getKey });
    let pending = null, busy = false;
    function account(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) throw new Error("A valid account identity is required.");
    }
    async function prepare(id, snapshot, backupPayload, localBackupRaw, backupId) {
      account(id);
      if (busy || pending) throw new Error("A cloud migration is already pending.");
      if (typeof localBackupRaw !== "string" || typeof backupId !== "string" || !backupId.trim()) throw new Error("An exact local backup and backup reference are required.");
      const row = await deps.readCloud(id);
      if (!row || row.user_id !== id || !row.updated_at || !row.data) throw new Error("The expected account cloud row is missing or invalid; no write was made.");
      if (canonical(row.data) !== canonical(snapshot)) throw new Error("Cloud data changed or does not match the migration snapshot; no write was made.");
      const preserved = await deps.preserveBackup(id, backupId, localBackupRaw);
      if (!preserved || preserved.saved !== true || preserved.backupId !== backupId) {
        throw new Error("A durable exact local backup was not confirmed; migration was not prepared.");
      }
      const candidate = await planner.prepare(id, snapshot, { kind: "cloud", backupId, backupPayload });
      pending = { accountId:id, backupId, candidate, legacyRow:JSON.parse(JSON.stringify(row)), localBackupRaw, digest:canonical(snapshot) };
      return Object.freeze({ ready:true, accountId:id, backupId, expectedCloudVersion:row.updated_at, localBackupPreserved:true, durableBackupConfirmed:true, cloudWritesPerformed:false });
    }
    async function commit(id, confirmed) {
      account(id);
      if (confirmed !== true) throw new Error("Explicit confirmation is required.");
      if (!pending || pending.accountId !== id) throw new Error("No verified migration is pending for this account.");
      if (busy) throw new Error("Cloud migration is already in progress.");
      busy = true;
      const job = pending;
      let encryptedVersion = null;
      try {
        const verified = await planner.verifyCandidate(id, job.candidate, job.backupId);
        if (canonical(verified.snapshot) !== job.digest) throw new Error("Prepared candidate no longer matches the legacy snapshot.");
        const write = await deps.writeEncryptedCAS(id, job.legacyRow.updated_at, job.candidate.envelope);
        if (!write || write.saved !== true || typeof write.updatedAt !== "string" || !write.updatedAt) throw new Error("Cloud compare-and-swap failed; legacy cloud data was not replaced.");
        encryptedVersion = write.updatedAt;
        const row = await deps.readCloud(id);
        if (!row || row.user_id !== id || row.updated_at !== encryptedVersion) throw new Error("Encrypted cloud read-back version/account mismatch.");
        const key = await deps.getKey(id);
        const state = await deps.crypto.decryptPlannerState(key, id, row.data);
        if (canonical(state) !== job.digest) throw new Error("Encrypted cloud read-back does not match the legacy snapshot.");
        pending = null;
        return Object.freeze({ saved:true, verified:true, accountId:id, cloudVersion:encryptedVersion, legacyCloudBackupPreserved:true, localBackupPreserved:true });
      } catch (error) {
        if (encryptedVersion) {
          try {
            const rollback = await deps.restoreLegacyCAS(id, encryptedVersion, job.legacyRow);
            if (rollback && rollback.saved === true) throw Object.assign(new Error(error.message + " Automatic CAS rollback restored the original cloud row."), { rollback:"restored" });
            throw Object.assign(new Error(error.message + " Rollback refused because the cloud row changed; manual recovery is required."), { rollback:"refused" });
          } catch (rollbackError) {
            if (rollbackError && rollbackError.rollback) throw rollbackError;
            throw Object.assign(new Error(error.message + " Rollback failed; preserved backups are required for recovery."), { rollback:"failed" });
          }
        }
        throw error;
      } finally { busy = false; }
    }
    function cancel(id) {
      account(id);
      if (busy) throw new Error("Cannot cancel while a cloud migration is in progress.");
      if (pending && pending.accountId !== id) throw new Error("Cannot cancel another account's migration.");
      pending = null;
      return Object.freeze({ cancelled:true, cloudWritesPerformed:false, localBackupPreserved:true });
    }
    function snapshot() { return Object.freeze({ awaitingConfirmation:!!pending, accountId:pending ? pending.accountId : null, backupId:pending ? pending.backupId : null, busy }); }
    return Object.freeze({ prepare, commit, cancel, snapshot });
  }
  root.MyPlannerE2EECloudMigration = Object.freeze({ createCloudMigration });
})(typeof window !== "undefined" ? window : globalThis);
