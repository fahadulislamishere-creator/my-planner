/* App-facing E2EE controller. All planner reads are gated behind an unlocked key.
 * This module is intentionally not activated by index.html until the Supabase
 * migration and legacy-account onboarding UX are deployed and tested together.
 */
(function (root) {
  "use strict";

  function createAppController(options) {
    const deps = options || {};
    if (!deps.db || !deps.crypto || typeof deps.argon2id !== "function") {
      throw new Error("Supabase, E2EE crypto, and Argon2id dependencies are required.");
    }
    if (typeof deps.onUnlocked !== "function") {
      throw new Error("An application data handoff callback is required.");
    }

    const session = deps.session || root.MyPlannerE2EESession.createSessionController({
      crypto: deps.crypto,
      argon2id: deps.argon2id,
      kdfParams: deps.kdfParams
    });
    const repository = deps.repository || root.MyPlannerE2EESupabaseRepository.createSupabaseRepository(deps.db);
    const boundary = root.MyPlannerE2EEStorage.createStorageBoundary({
      crypto: deps.crypto,
      getKey: accountId => {
        const active = session.snapshot();
        if (active.status !== "unlocked" || active.userId !== accountId) {
          throw new Error("Planner data is locked or belongs to another account.");
        }
        return session.getKey();
      }
    });
    const adapter = root.MyPlannerE2EEPlannerAdapter.createPlannerAdapter({
      boundary,
      storage: deps.storage || root.localStorage,
      db: deps.db
    });

    let activeAccount = null;
    const gate = root.MyPlannerE2EEAuthGate.createAuthGate({
      session,
      fetchPasswordEnvelope: async accountId => {
        const row = await repository.read(accountId);
        if (!row) throw new Error("This account has no E2EE setup. Legacy migration or new-account setup is required.");
        if (row.setupStatus !== "confirmed" || !row.passwordEnvelope) {
          throw new Error("E2EE recovery setup is incomplete. Planner data remains locked.");
        }
        return row.passwordEnvelope;
      },
      // New-account provisioning is deliberately delegated to the recovery
      // state machine; never create a password-only envelope here.
      persistPasswordEnvelope: async () => {
        throw new Error("Use the verified recovery setup flow before enabling planner storage.");
      },
      onUnlocked: async accountId => {
        const localState = await adapter.loadLocal(accountId);
        const cloud = await adapter.loadCloud(accountId);
        if (activeAccount !== accountId) throw new Error("Account changed while loading encrypted planner data.");
        await deps.onUnlocked(accountId, {
          localState,
          cloudState: cloud.state,
          cloudUpdatedAt: cloud.updatedAt
        });
      }
    });

    async function restore(accountId) {
      activeAccount = accountId;
      return gate.restore(accountId);
    }
    async function unlock(accountId, password) {
      if (activeAccount !== accountId) {
        session.lock();
        activeAccount = accountId;
      }
      return gate.unlock(accountId, password);
    }
    function assertUnlocked(accountId) {
      const state = gate.snapshot();
      if (state.status !== "unlocked" || state.userId !== accountId || activeAccount !== accountId) {
        throw new Error("Unlock this account before accessing planner data.");
      }
    }
    async function loadCloud(accountId) {
      assertUnlocked(accountId);
      return adapter.loadCloud(accountId);
    }
    async function saveLocal(accountId, state) {
      assertUnlocked(accountId);
      return adapter.saveLocal(accountId, state);
    }
    async function saveCloud(accountId, state, expectedUpdatedAt) {
      assertUnlocked(accountId);
      return adapter.saveCloud(accountId, state, expectedUpdatedAt);
    }
    async function decodeRealtime(accountId, row) {
      assertUnlocked(accountId);
      return adapter.decodeRealtime(accountId, row);
    }
    function lock() {
      activeAccount = null;
      return gate.lock();
    }

    return Object.freeze({
      restore, unlock, lock, snapshot: gate.snapshot,
      loadCloud, saveLocal, saveCloud, decodeRealtime
    });
  }

  root.MyPlannerE2EEApp = Object.freeze({ createAppController });
})(typeof window !== "undefined" ? window : globalThis);
