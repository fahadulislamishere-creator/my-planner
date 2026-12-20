/* Supabase-independent envelope repository adapter.
 * The injected repository must enforce unique insert and atomic compare-and-set.
 * This module contains no service-role key and performs no network/database work itself.
 */
(function (root) {
  "use strict";

  function createEnvelopeStore(options) {
    const repo = options || {};
    for (const name of ["read", "insertIfAbsent", "confirmPending"]) {
      if (typeof repo[name] !== "function") throw new Error("Missing envelope repository method: " + name);
    }

    function validId(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }
    function validEnvelope(value, name, expectedFormat, needsKdf) {
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          value.format !== expectedFormat || value.version !== 1 ||
          typeof value.iv !== "string" || !value.iv ||
          typeof value.ciphertext !== "string" || !value.ciphertext ||
          (needsKdf && (!value.kdf || typeof value.kdf !== "object" || Array.isArray(value.kdf)))) {
        throw new Error("Invalid " + name + ".");
      }
    }
    // JSONB may return object keys in a different order from the submitted JSON.
    // Compare canonical JSON so read-back checks test values, not property order.
    function canonical(value) {
      if (Array.isArray(value)) return value.map(canonical);
      if (value && typeof value === "object") {
        const sorted = {};
        Object.keys(value).sort().forEach(key => { sorted[key] = canonical(value[key]); });
        return sorted;
      }
      return value;
    }
    function same(a, b) {
      return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
    }
    function validateRow(row) {
      if (!row || typeof row !== "object" || Array.isArray(row) ||
          !["pending", "confirmed"].includes(row.setupStatus)) {
        throw new Error("Malformed E2EE envelope record.");
      }
      validEnvelope(row.passwordEnvelope, "password envelope", "my-planner-key-envelope", true);
      validEnvelope(row.recoveryEnvelope, "recovery envelope", "my-planner-recovery-key-envelope", false);
      if (row.setupStatus === "pending") {
        validEnvelope(row.pendingRecoveryKeyEnvelope, "pending recovery envelope", "my-planner-pending-recovery-key-envelope", true);
      }
      if (row.setupStatus === "confirmed" && row.pendingRecoveryKeyEnvelope != null) {
        throw new Error("Confirmed setup must not retain pending recovery material.");
      }
      return row;
    }

    async function readEnvelopes(userId) {
      validId(userId);
      const row = await repo.read(userId);
      return row == null ? null : validateRow(row);
    }

    async function createSetup(userId, input) {
      validId(userId);
      if (!input || typeof input !== "object") throw new Error("Setup envelopes are required.");
      validEnvelope(input.passwordEnvelope, "password envelope", "my-planner-key-envelope", true);
      validEnvelope(input.recoveryEnvelope, "recovery envelope", "my-planner-recovery-key-envelope", false);
      validEnvelope(input.pendingRecoveryKeyEnvelope, "pending recovery envelope", "my-planner-pending-recovery-key-envelope", true);
      const row = {
        passwordEnvelope: input.passwordEnvelope,
        recoveryEnvelope: input.recoveryEnvelope,
        pendingRecoveryKeyEnvelope: input.pendingRecoveryKeyEnvelope,
        setupStatus: "pending"
      };
      const created = await repo.insertIfAbsent(userId, row);
      if (!created) throw new Error("E2EE setup already exists; refusing to replace it.");
      const saved = validateRow(created);
      if (!same(saved, row)) throw new Error("Created envelope record did not match the requested setup.");
      return saved;
    }

    async function confirmSetup(userId, expectedPendingEnvelope) {
      validId(userId);
      validEnvelope(expectedPendingEnvelope, "expected pending recovery envelope", "my-planner-pending-recovery-key-envelope", true);
      const current = await readEnvelopes(userId);
      if (!current) throw new Error("No E2EE setup exists for this account.");
      if (current.setupStatus === "confirmed" && current.pendingRecoveryKeyEnvelope == null) {
        return current; // idempotent response-loss retry; caller still checks envelope identity
      }
      if (current.setupStatus !== "pending" ||
          !same(current.pendingRecoveryKeyEnvelope, expectedPendingEnvelope)) {
        throw new Error("Pending setup changed; confirmation was rejected.");
      }
      // Contract: repository implementation must execute a single atomic UPDATE
      // with user_id, setup_status='pending' and exact pending envelope in WHERE.
      const result = await repo.confirmPending(userId, expectedPendingEnvelope);
      if (!result) throw new Error("Atomic setup confirmation matched no row.");
      const confirmed = validateRow(result);
      if (confirmed.setupStatus !== "confirmed" || confirmed.pendingRecoveryKeyEnvelope != null) {
        throw new Error("Server did not confirm and clear the pending recovery envelope.");
      }
      if (!same(confirmed.passwordEnvelope, current.passwordEnvelope) ||
          !same(confirmed.recoveryEnvelope, current.recoveryEnvelope)) {
        throw new Error("Confirmed envelopes do not match the pending setup.");
      }
      return confirmed;
    }

    return Object.freeze({ readEnvelopes, createSetup, confirmSetup });
  }

  root.MyPlannerE2EEEnvelopeStore = Object.freeze({ createEnvelopeStore });
})(typeof window !== "undefined" ? window : globalThis);
