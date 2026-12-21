/* Supabase JS repository for planner_e2ee_keys.
 * Browser-client only: relies on authenticated JWT + RLS; never accepts service-role credentials.
 * The table/schema must be provisioned and integration-tested separately before use.
 */
(function (root) {
  "use strict";

  const TABLE = "planner_e2ee_keys";
  const COLUMNS = "user_id,password_envelope,recovery_envelope,pending_recovery_key_envelope,setup_status,envelope_version,updated_at";

  function createSupabaseRepository(client) {
    if (!client || typeof client.from !== "function") {
      throw new Error("An authenticated Supabase client is required.");
    }
    async function assertAuthenticatedUser(userId) {
      if (typeof userId !== "string" || !userId.trim() || userId.length > 256) {
        throw new Error("A valid account identity is required.");
      }
      if (!client.auth || typeof client.auth.getUser !== "function") {
        throw new Error("Supabase authenticated-user verification is required.");
      }
      const { data, error } = await client.auth.getUser();
      if (error) throw error;
      if (!data || !data.user || data.user.id !== userId) {
        throw new Error("The requested account does not match the authenticated Supabase user.");
      }
    }

    function mapRow(row) {
      if (!row) return null;
      return {
        userId: row.user_id,
        passwordEnvelope: row.password_envelope,
        recoveryEnvelope: row.recovery_envelope,
        pendingRecoveryKeyEnvelope: row.pending_recovery_key_envelope,
        setupStatus: row.setup_status,
        envelopeVersion: row.envelope_version,
        updatedAt: row.updated_at
      };
    }

    return Object.freeze({
      async read(userId) {
        await assertAuthenticatedUser(userId);
        const { data, error } = await client.from(TABLE)
          .select(COLUMNS).eq("user_id", userId).maybeSingle();
        if (error) throw error;
        return mapRow(data);
      },
      async insertIfAbsent(userId, row) {
        await assertAuthenticatedUser(userId);
        if (!row || !["pending", "confirmed"].includes(row.setupStatus) ||
            !row.passwordEnvelope || !row.recoveryEnvelope ||
            (row.setupStatus === "pending" && !row.pendingRecoveryKeyEnvelope) ||
            (row.setupStatus === "confirmed" && row.pendingRecoveryKeyEnvelope != null)) {
          throw new Error("E2EE key-envelope setup state is invalid.");
        }
        const payload = {
          user_id: userId,
          password_envelope: row.passwordEnvelope,
          recovery_envelope: row.recoveryEnvelope,
          pending_recovery_key_envelope: row.pendingRecoveryKeyEnvelope,
          setup_status: row.setupStatus,
          envelope_version: 1
        };
        const { data, error } = await client.from(TABLE)
          .insert(payload).select(COLUMNS).maybeSingle();
        if (error && error.code === "23505") return null;
        if (error) throw error;
        return mapRow(data);
      },
      async confirmPending(userId, expectedPendingEnvelope) {
        await assertAuthenticatedUser(userId);
        if (!expectedPendingEnvelope || typeof expectedPendingEnvelope !== "object") {
          throw new Error("A pending recovery envelope is required.");
        }
        // A single UPDATE with all compare-and-set predicates. JSONB equality is
        // evaluated by PostgreSQL; do not split this into read-then-write calls.
        const { data, error } = await client.from(TABLE)
          .update({
            setup_status: "confirmed",
            pending_recovery_key_envelope: null,
            updated_at: new Date().toISOString()
          })
          .eq("user_id", userId)
          .eq("setup_status", "pending")
          .eq("pending_recovery_key_envelope", JSON.stringify(expectedPendingEnvelope))
          .select(COLUMNS).maybeSingle();
        if (error) throw error;
        return mapRow(data);
      }
    });
  }

  root.MyPlannerE2EESupabaseRepository = Object.freeze({ createSupabaseRepository });
})(typeof window !== "undefined" ? window : globalThis);
