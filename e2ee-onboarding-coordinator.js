/* Coordinates recovery setup/recovery with the app's unlock gate.
 * This is groundwork only: index.html must not enable sync until migration,
 * browser qualification, and the complete encrypted data-path integration pass.
 */
(function (root) {
  "use strict";

  function createOnboardingCoordinator(options) {
    const deps = options || {};
    const app = deps.app;
    const recovery = deps.recovery;
    if (!app || !recovery) throw new Error("App and recovery controllers are required.");
    for (const name of ["inspect", "startSetup", "resumeAfterReload", "getRecoveryCode",
      "getConfirmationChallenge", "confirmRecoverySaved", "recover", "lock"]) {
      if (typeof recovery[name] !== "function") throw new Error("Missing recovery controller method: " + name);
    }
    for (const name of ["restore", "unlock", "lock", "snapshot"]) {
      if (typeof app[name] !== "function") throw new Error("Missing app controller method: " + name);
    }

    let accountId = null;
    let generation = 0;
    let state = Object.freeze({ status: "locked", accountId: null, canSync: false, error: null });
    const snapshot = () => state;
    const current = (ticket, id) => ticket === generation && accountId === id;
    function set(status, id, error) {
      state = Object.freeze({ status, accountId: id || null, canSync: status === "ready", error: error || null });
      return state;
    }
    function validId(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) throw new Error("A valid account identity is required.");
    }
    function begin(id) {
      validId(id);
      // Every operation supersedes earlier async work, even on the same account.
      // Otherwise a slow inspect/restore could overwrite a newer setup or unlock.
      generation += 1;
      if (accountId !== id) {
        app.lock();
        recovery.lock();
        accountId = id;
      }
      return generation;
    }
    async function inspect(id) {
      const ticket = begin(id);
      set("checking", id);
      try {
        const result = await recovery.inspect(id);
        if (!current(ticket, id)) return snapshot();
        return set(result.status, id, result.error);
      } catch (error) {
        if (!current(ticket, id)) return snapshot();
        return set("error", id, error.message || String(error));
      }
    }
    async function restore(id) {
      const ticket = begin(id);
      try {
        const result = await app.restore(id);
        if (!current(ticket, id)) return snapshot();
        return set(result.status === "unlocked" ? "ready" : result.reason || result.status, id, result.error);
      } catch (error) {
        if (!current(ticket, id)) return snapshot();
        app.lock();
        return set("error", id, error.message || String(error));
      }
    }
    async function unlock(id, password) {
      const ticket = begin(id);
      try {
        const result = await app.unlock(id, password);
        if (!current(ticket, id)) return snapshot();
        return set(result.status === "unlocked" ? "ready" : result.status, id, result.error);
      } catch (error) {
        if (!current(ticket, id)) return snapshot();
        app.lock();
        return set("error", id, error.message || String(error));
      }
    }
    async function startSetup(id, password) {
      const ticket = begin(id);
      try {
        const result = await recovery.startSetup(id, password);
        if (!current(ticket, id)) return snapshot();
        return set(result.status, id, result.error);
      } catch (error) {
        if (!current(ticket, id)) return snapshot();
        return set("error", id, error.message || String(error));
      }
    }
    async function resumeSetup(id, password) {
      const ticket = begin(id);
      try {
        const result = await recovery.resumeAfterReload(id, password);
        if (!current(ticket, id)) return snapshot();
        return set(result.status, id, result.error);
      } catch (error) {
        if (!current(ticket, id)) return snapshot();
        return set("error", id, error.message || String(error));
      }
    }
    function getRecoveryCode() {
      if (state.status !== "awaiting-recovery-confirmation") throw new Error("Recovery code is not available.");
      return recovery.getRecoveryCode();
    }
    function getConfirmationChallenge() {
      if (state.status !== "awaiting-recovery-confirmation") throw new Error("Recovery confirmation is not available.");
      return recovery.getConfirmationChallenge();
    }
    async function confirmRecoverySaved(answer) {
      if (state.status !== "awaiting-recovery-confirmation" || !accountId) {
        throw new Error("Recovery confirmation is not available.");
      }
      const id = accountId, ticket = generation;
      const result = await recovery.confirmRecoverySaved(answer);
      if (!current(ticket, id)) return snapshot();
      if (!result.canSync || result.status !== "ready") return set(result.status, id, result.error);
      // The recovery flow has confirmed the recovery envelope. Restore the same
      // device key through the app session before exposing planner operations.
      const unlocked = await app.restore(id);
      if (!current(ticket, id)) return snapshot();
      if (unlocked.status !== "unlocked") {
        app.lock();
        return set("error", id, unlocked.error || "Device key could not unlock planner storage.");
      }
      return set("ready", id);
    }
    async function recover(id, code) {
      const ticket = begin(id);
      try {
        const result = await recovery.recover(id, code);
        if (!current(ticket, id)) return snapshot();
        if (!result.canSync || result.status !== "ready") return set(result.status, id, result.error);
        const unlocked = await app.restore(id);
        if (!current(ticket, id)) return snapshot();
        if (unlocked.status !== "unlocked") {
          app.lock();
          return set("error", id, unlocked.error || "Recovered key could not unlock planner storage.");
        }
        return set("ready", id);
      } catch (error) {
        if (!current(ticket, id)) return snapshot();
        app.lock();
        return set("error", id, error.message || String(error));
      }
    }
    function lock() {
      generation += 1;
      accountId = null;
      recovery.lock();
      app.lock();
      return set("locked", null);
    }

    return Object.freeze({ snapshot, inspect, restore, unlock, startSetup, resumeSetup,
      getRecoveryCode, getConfirmationChallenge, confirmRecoverySaved, recover, lock, signOut: lock });
  }

  root.MyPlannerE2EEOnboarding = Object.freeze({ createOnboardingCoordinator });
})(typeof window !== "undefined" ? window : globalThis);
