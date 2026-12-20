/* Coordinates the E2EE recovery and planner-unlock steps for an onboarding UI.
 * Recovery codes are returned only for the active confirmation screen and are
 * never persisted by this coordinator.
 */
(function (root) {
  "use strict";

  function createOnboardingController(options) {
    const deps = options || {};
    const recovery = deps.recovery;
    const app = deps.app;
    if (!recovery || !app) throw new Error("Recovery and planner app controllers are required.");
    for (const name of ["inspect", "startSetup", "resumeSetup", "getRecoveryCode",
      "getConfirmationChallenge", "confirmRecoverySaved", "recover", "lock"]) {
      if (typeof recovery[name] !== "function") throw new Error("Recovery controller is missing " + name + ".");
    }
    for (const name of ["restore", "unlock", "lock"]) {
      if (typeof app[name] !== "function") throw new Error("Planner app controller is missing " + name + ".");
    }

    let accountId = null;
    let operationId = 0;
    let state = Object.freeze({ status: "locked", accountId: null, error: null });

    function begin(id) {
      accountId = id;
      operationId += 1;
      return operationId;
    }
    function isCurrent(id, token) {
      return operationId === token && accountId === id;
    }
    function staleResult(id) {
      return Object.freeze({ status: "stale", accountId: id, error: "This operation was superseded by an account change or lock." });
    }

    function set(status, id, error) {
      state = Object.freeze({ status, accountId: id || null, error: error || null });
      return state;
    }
    function assertAccount(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }
    function pendingSetup(snapshot) {
      if (snapshot.status !== "awaiting-recovery-confirmation") return { recovery: snapshot };
      return {
        recovery: snapshot,
        recoveryCode: recovery.getRecoveryCode(),
        confirmationChallenge: recovery.getConfirmationChallenge()
      };
    }
    async function inspect(id) {
      assertAccount(id);
      const token = begin(id);
      const result = await recovery.inspect(id);
      if (!isCurrent(id, token)) return staleResult(id);
      set(result.status, id, result.error);
      return result;
    }
    async function startSetup(id, password) {
      assertAccount(id);
      const token = begin(id);
      set("setting-up", id);
      const result = await recovery.startSetup(id, password);
      if (!isCurrent(id, token)) return staleResult(id);
      set(result.status, id, result.error);
      return pendingSetup(result);
    }
    async function resumeSetup(id, password) {
      assertAccount(id);
      const token = begin(id);
      set("resuming-setup", id);
      const result = await recovery.resumeSetup(id, password);
      if (!isCurrent(id, token)) return staleResult(id);
      set(result.status, id, result.error);
      return pendingSetup(result);
    }
    async function confirmRecoverySaved(answer) {
      if (!accountId) throw new Error("No account setup is active.");
      const id = accountId;
      const token = ++operationId;
      const result = await recovery.confirmRecoverySaved(answer);
      if (!isCurrent(id, token)) return staleResult(id);
      set(result.status, id, result.error);
      if (result.status !== "ready" || result.canSync !== true) return result;
      const unlocked = await app.restore(id);
      if (!isCurrent(id, token)) return staleResult(id);
      if (unlocked.status !== "unlocked") {
        set("ready-but-locked", id, unlocked.error || "Recovery is confirmed; unlock the planner to continue.");
        return Object.freeze({ recovery: result, planner: unlocked });
      }
      set("unlocked", id);
      return Object.freeze({ recovery: result, planner: unlocked });
    }
    async function unlock(id, password) {
      assertAccount(id);
      const token = begin(id);
      set("unlocking", id);
      const result = await app.unlock(id, password);
      if (!isCurrent(id, token)) return staleResult(id);
      set(result.status, id, result.error);
      return result;
    }
    async function recover(id, code) {
      assertAccount(id);
      const token = begin(id);
      set("recovering", id);
      const result = await recovery.recover(id, code);
      if (!isCurrent(id, token)) return staleResult(id);
      if (result.status !== "ready" || result.canSync !== true) {
        set(result.status, id, result.error);
        return result;
      }
      const unlocked = await app.restore(id);
      if (!isCurrent(id, token)) return staleResult(id);
      set(unlocked.status === "unlocked" ? "unlocked" : "ready-but-locked", id, unlocked.error);
      return Object.freeze({ recovery: result, planner: unlocked });
    }
    function lock() {
      operationId += 1;
      accountId = null;
      recovery.lock();
      app.lock();
      return set("locked", null);
    }

    return Object.freeze({ snapshot: () => state, inspect, startSetup, resumeSetup,
      confirmRecoverySaved, unlock, recover, lock, signOut: lock });
  }

  root.MyPlannerE2EEOnboarding = Object.freeze({ createOnboardingController });
})(typeof window !== "undefined" ? window : globalThis);
