/* Single construction point for the E2EE browser runtime.
 * Call only after Supabase authentication; never stores account passwords.
 * KDF work runs in a same-origin, self-hosted dedicated Worker.
 */
(function (root) {
  "use strict";

  function createRuntime(options) {
    const deps = options || {};
    const required = [
      ["db", deps.db],
      ["crypto", deps.crypto || root.MyPlannerE2EE],
      ["storage", deps.storage || root.localStorage],
      ["workerUrl", deps.workerUrl],
      ["kdfParams", deps.kdfParams],
      ["onUnlocked", deps.onUnlocked]
    ];
    required.forEach(([name, value]) => {
      if (value == null || value === "") throw new Error("E2EE runtime requires " + name + ".");
    });
    const crypto = deps.crypto || root.MyPlannerE2EE;
    const workerFactory = deps.workerFactory || root.MyPlannerArgon2WorkerProvider;
    const repositoryFactory = deps.repositoryFactory || root.MyPlannerE2EESupabaseRepository;
    const appFactory = deps.appFactory || root.MyPlannerE2EEApp;
    const recoveryFactory = deps.recoveryFactory || root.MyPlannerE2EERecoveryController;
    const onboardingFactory = deps.onboardingFactory || root.MyPlannerE2EEOnboarding;
    if (!workerFactory || !repositoryFactory || !appFactory || !recoveryFactory || !onboardingFactory) {
      throw new Error("One or more E2EE runtime modules have not been loaded.");
    }
    if (typeof deps.onUnlocked !== "function") throw new Error("An unlocked planner handoff callback is required.");

    const argon2id = workerFactory.createWorkerProvider(deps.workerUrl, {
      Worker: deps.Worker
    });
    const repository = repositoryFactory.createSupabaseRepository(deps.db);
    const app = appFactory.createAppController({
      db: deps.db,
      repository,
      crypto,
      argon2id,
      kdfParams: deps.kdfParams,
      storage: deps.storage || root.localStorage,
      session: deps.session,
      onUnlocked: deps.onUnlocked
    });
    const recovery = recoveryFactory.createRecoveryController({
      crypto,
      repository,
      argon2id,
      kdfParams: deps.kdfParams
    });
    const migration = deps.migration || null;
    const onboarding = onboardingFactory.createOnboardingController({ app, recovery, migration });

    let disposed = false;
    function lock() {
      if (disposed) return;
      return onboarding.lock();
    }
    function dispose() {
      if (disposed) return;
      onboarding.lock();
      disposed = true;
      if (deps.session && typeof deps.session.dispose === "function") deps.session.dispose();
    }
    return Object.freeze({
      argon2id,
      repository,
      app,
      recovery,
      migration,
      onboarding,
      lock,
      dispose
    });
  }

  root.MyPlannerE2EERuntime = Object.freeze({ createRuntime });
})(typeof window !== "undefined" ? window : globalThis);
