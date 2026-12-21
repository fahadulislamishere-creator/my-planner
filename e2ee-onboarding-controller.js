/* Coordinates E2EE onboarding with planner unlock.
 * Recovery completion is followed by a fresh device-key restore through the
 * app gate. This module does not alter legacy planner data or activate UI.
 */
(function (root) {
  "use strict";

  function createOnboardingController(options) {
    const deps = options || {};
    const app = deps.app;
    const recovery = deps.recovery;
    const migration = deps.migration || null;
    if (!app || !recovery) throw new Error("E2EE app and recovery controllers are required.");
    for (const name of ["restore", "unlock", "lock", "snapshot"]) {
      if (typeof app[name] !== "function") throw new Error("Missing app controller method: " + name);
    }
    for (const name of ["inspect", "startSetup", "resumeSetup", "resumeAfterReload",
      "confirmRecoverySaved", "recover", "lock", "snapshot"]) {
      if (typeof recovery[name] !== "function") throw new Error("Missing recovery controller method: " + name);
    }

    let accountId = null;
    let busy = false;

    function assertAccount(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }
    function selectAccount(id) {
      assertAccount(id);
      if (accountId !== id) {
        recovery.lock();
        app.lock();
        accountId = id;
      }
    }
    function assertSelected(id) {
      assertAccount(id);
      if (accountId !== id) throw new Error("Select and inspect this account before continuing.");
    }
    async function runExclusive(operation) {
      if (busy) throw new Error("Another E2EE onboarding operation is already in progress.");
      busy = true;
      try { return await operation(); }
      finally { busy = false; }
    }
    async function activateIfReady(result, id) {
      if (result && result.status === "ready" && result.canSync === true) {
        const restored = await app.restore(id);
        if (restored.status !== "unlocked") {
          throw new Error("Recovery succeeded, but planner unlock could not be verified. Data remains locked.");
        }
        return Object.freeze({ recovery: result, planner: restored, active: true });
      }
      return Object.freeze({ recovery: result, planner: app.snapshot(), active: false });
    }

    async function inspect(id) {
      selectAccount(id);
      return recovery.inspect(id);
    }
    async function restore(id) {
      selectAccount(id);
      return app.restore(id);
    }
    async function unlock(id, password) {
      selectAccount(id);
      return runExclusive(() => app.unlock(id, password));
    }
    async function startSetup(id, password) {
      selectAccount(id);
      return runExclusive(() => recovery.startSetup(id, password));
    }
    async function resumeSetup(id) {
      assertSelected(id);
      return runExclusive(() => recovery.resumeSetup());
    }
    async function resumeAfterReload(id, password) {
      selectAccount(id);
      return runExclusive(() => recovery.resumeAfterReload(id, password));
    }
    async function confirmRecoverySaved(id, answer) {
      assertSelected(id);
      return runExclusive(async () => {
        const result = await recovery.confirmRecoverySaved(answer);
        return activateIfReady(result, id);
      });
    }
    async function recover(id, code) {
      selectAccount(id);
      return runExclusive(async () => {
        const result = await recovery.recover(id, code);
        return activateIfReady(result, id);
      });
    }
    function previewBackup(id, text, source) {
      assertSelected(id);
      if (!migration || typeof migration.preview !== "function") {
        throw new Error("Legacy backup migration is unavailable.");
      }
      return migration.preview(id, text, source);
    }
    async function prepareMigration(id, text, snapshot, source) {
      assertSelected(id);
      if (!migration || typeof migration.prepare !== "function") {
        throw new Error("Legacy backup migration is unavailable.");
      }
      return runExclusive(() => migration.prepare(id, text, snapshot, source));
    }
    async function commitMigration(id, explicitConfirmation) {
      assertSelected(id);
      if (!migration || typeof migration.commit !== "function") {
        throw new Error("Legacy backup migration commit is unavailable.");
      }
      return runExclusive(() => migration.commit(id, explicitConfirmation === true));
    }
    function cancelMigration(id) {
      assertSelected(id);
      if (!migration || typeof migration.cancel !== "function") {
        throw new Error("Legacy backup migration is unavailable.");
      }
      return migration.cancel(id);
    }
    function lock() {
      recovery.lock();
      app.lock();
      accountId = null;
      return Object.freeze({ accountId: null, recovery: recovery.snapshot(), planner: app.snapshot() });
    }
    function snapshot() {
      return Object.freeze({
        accountId,
        busy,
        recovery: recovery.snapshot(),
        planner: app.snapshot()
      });
    }

    return Object.freeze({
      inspect, restore, unlock, startSetup, resumeSetup, resumeAfterReload,
      confirmRecoverySaved, recover, previewBackup, prepareMigration,
      commitMigration, cancelMigration, lock, snapshot
    });
  }

  root.MyPlannerE2EEOnboarding = Object.freeze({ createOnboardingController });
})(typeof window !== "undefined" ? window : globalThis);
