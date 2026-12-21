/* My Planner E2EE auth gate — orchestration only; not wired into index.html.
 * Never retains passwords. Planner data must not load until the gate reports unlocked.
 */
(function (root) {
  "use strict";

  function createAuthGate(options) {
    if (!options || !options.session) throw new Error("An E2EE session controller is required.");
    if (typeof options.fetchPasswordEnvelope !== "function" ||
        typeof options.persistPasswordEnvelope !== "function") {
      throw new Error("Password-envelope storage adapters are required.");
    }
    const session = options.session;
    const onUnlocked = typeof options.onUnlocked === "function" ? options.onUnlocked : async () => {};
    let state = Object.freeze({ status: "locked", userId: null, reason: null, error: null });
    let generation = 0;

    function snapshot() { return state; }
    function current(ticket, userId) {
      return ticket === generation && state.userId === userId;
    }
    function set(status, userId, reason, error) {
      state = Object.freeze({ status, userId: userId || null, reason: reason || null,
        error: error ? (error.message || String(error)) : null });
      return state;
    }
    function validateUser(userId) {
      if (typeof userId !== "string" || !userId.trim() || userId.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }

    async function restore(userId) {
      validateUser(userId);
      const ticket = ++generation;
      set("restoring", userId);
      try {
        const result = await session.restore(userId);
        if (!current(ticket, userId)) return snapshot();
        if (result.status === "error") throw new Error("Stored device key could not be restored.");
        if (result.status !== "unlocked") return set("locked", userId, "password-required");
        await onUnlocked(userId);
        if (!current(ticket, userId)) return snapshot();
        return set("unlocked", userId);
      } catch (error) {
        if (!current(ticket, userId)) return snapshot();
        // If device restore or the planner-load callback fails, do not leave a
        // usable DEK behind an auth-gate error state.
        session.lock();
        return set("error", userId, "restore-failed", error);
      }
    }

    async function unlock(userId, password) {
      validateUser(userId);
      if (typeof password !== "string" || !password.length) {
        throw new Error("Account password is required to unlock planner data.");
      }
      const ticket = ++generation;
      set("unlocking", userId);
      try {
        const envelope = await options.fetchPasswordEnvelope(userId);
        if (!current(ticket, userId)) return snapshot();
        if (!envelope) throw new Error("This account has no E2EE key envelope; automatic initialization is blocked.");
        const result = await session.unlock(userId, password, envelope);
        if (!current(ticket, userId)) return snapshot();
        if (result.status !== "unlocked") throw new Error("Planner key could not be unlocked.");
        await onUnlocked(userId);
        if (!current(ticket, userId)) return snapshot();
        return set("unlocked", userId);
      } catch (error) {
        if (!current(ticket, userId)) return snapshot();
        // A failed planner-load callback must revoke the just-unlocked key.
        session.lock();
        return set("error", userId, "password-unlock-failed", error);
      }
    }

    // Must be called only from an explicit new-account setup path. Existing or
    // legacy accounts must use unlock(); a missing envelope is never treated as new.
    async function initializeNewAccount(userId, password) {
      validateUser(userId);
      if (typeof password !== "string" || !password.length) {
        throw new Error("Account password is required to initialize planner encryption.");
      }
      const ticket = ++generation;
      set("initializing", userId);
      try {
        const existing = await options.fetchPasswordEnvelope(userId);
        if (!current(ticket, userId)) return snapshot();
        if (existing) throw new Error("An E2EE key envelope already exists for this account.");
        const result = await session.initialize(userId, password);
        if (!current(ticket, userId)) return snapshot();
        if (result.session.status !== "unlocked" || !result.passwordEnvelope) {
          throw new Error("Planner encryption initialization did not complete.");
        }
        await options.persistPasswordEnvelope(userId, result.passwordEnvelope);
        if (!current(ticket, userId)) return snapshot();
        await onUnlocked(userId);
        if (!current(ticket, userId)) return snapshot();
        return set("unlocked", userId);
      } catch (error) {
        if (!current(ticket, userId)) return snapshot();
        session.lock();
        return set("error", userId, "initialization-failed", error);
      }
    }

    function lock() {
      generation += 1;
      session.lock();
      return set("locked", null);
    }

    return Object.freeze({ snapshot, restore, unlock, initializeNewAccount, lock, signOut: lock });
  }

  root.MyPlannerE2EEAuthGate = Object.freeze({ createAuthGate });
})(typeof window !== "undefined" ? window : globalThis);
