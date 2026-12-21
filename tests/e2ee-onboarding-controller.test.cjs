const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Promise };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-onboarding-controller.js", "utf8"), sandbox);

function fixture() {
  const events = [];
  let recoveryState = { status: "locked", canSync: false };
  let plannerState = { status: "locked", userId: null };
  const app = {
    async restore(id) {
      events.push(["app.restore", id]);
      plannerState = { status: "unlocked", userId: id };
      return plannerState;
    },
    async unlock(id, password) {
      events.push(["app.unlock", id, password]);
      plannerState = { status: "unlocked", userId: id };
      return plannerState;
    },
    lock() { events.push(["app.lock"]); plannerState = { status: "locked", userId: null }; },
    snapshot() { return plannerState; }
  };
  const recovery = {
    lock() { events.push(["recovery.lock"]); recoveryState = { status: "locked", canSync: false }; },
    snapshot() { return recoveryState; },
    async inspect(id) { events.push(["inspect", id]); recoveryState = { status: "new-account", canSync: false }; return recoveryState; },
    async startSetup(id, password) { events.push(["setup", id]); recoveryState = { status: "awaiting-recovery-confirmation", canSync: false }; return recoveryState; },
    async resumeSetup() { events.push(["resume"]); return recoveryState; },
    async resumeAfterReload(id) { events.push(["resumeReload", id]); return recoveryState; },
    async confirmRecoverySaved(answer) { events.push(["confirm", answer]); recoveryState = { status: "ready", canSync: true }; return recoveryState; },
    async recover(id, code) { events.push(["recover", id]); recoveryState = { status: "ready", canSync: true }; return recoveryState; }
  };
  const migration = {
    preview(id) { events.push(["preview", id]); return { writesPerformed: false }; },
    async prepare(id) { events.push(["prepare", id]); return { ready: true }; },
    async commit(id, confirmed) { events.push(["commitMigration", id, confirmed]); if (confirmed !== true) throw new Error("Explicit confirmation is required."); return { saved: true, legacyDataPreserved: true }; },
    cancel(id) { events.push(["cancelMigration", id]); return { cancelled: true }; }
  };
  return { controller: sandbox.MyPlannerE2EEOnboarding.createOnboardingController({ app, recovery, migration }), events };
}

test("account selection locks both recovery and planner contexts before switching", async () => {
  const f = fixture();
  await f.controller.inspect("account-a");
  await f.controller.inspect("account-b");
  assert.deepEqual(f.events.slice(0, 6), [
    ["recovery.lock"], ["app.lock"], ["inspect", "account-a"],
    ["recovery.lock"], ["app.lock"], ["inspect", "account-b"]
  ]);
});

test("recovery confirmation activates planner only after recovery is ready", async () => {
  const f = fixture();
  await f.controller.inspect("account-a");
  await f.controller.startSetup("account-a", "password");
  const result = await f.controller.confirmRecoverySaved("account-a", "AB");
  assert.equal(result.active, true);
  assert.equal(result.planner.status, "unlocked");
  assert.deepEqual(f.events.slice(-2), [["confirm", "AB"], ["app.restore", "account-a"]]);
});

test("recovery code activation restores device key before planner use", async () => {
  const f = fixture();
  const result = await f.controller.recover("account-a", "recovery-code");
  assert.equal(result.active, true);
  assert.deepEqual(f.events.slice(-2), [["recover", "account-a"], ["app.restore", "account-a"]]);
});

test("legacy backup preview and preparation are account-scoped and commit requires explicit confirmation", async () => {
  const f = fixture();
  await f.controller.inspect("account-a");
  assert.equal(f.controller.previewBackup("account-a", "backup", { kind: "local", backupId: "b1" }).writesPerformed, false);
  assert.equal((await f.controller.prepareMigration("account-a", "backup", { tasks: [] }, { kind: "local", backupId: "b1" })).ready, true);
  await assert.rejects(() => f.controller.commitMigration("account-a", false), /Explicit confirmation/);
  const committed = await f.controller.commitMigration("account-a", true);
  assert.equal(committed.saved, true);
  assert.deepEqual(f.events.slice(-3), [["preview", "account-a"], ["prepare", "account-a"], ["commitMigration", "account-a", true]]);
});

test("cannot use another account's migration state without selecting it", async () => {
  const f = fixture();
  await f.controller.inspect("account-a");
  assert.throws(() => f.controller.previewBackup("account-b", "backup", { kind: "local", backupId: "b2" }), /Select and inspect/);
});

test("lock clears both contexts and account identity", async () => {
  const f = fixture();
  await f.controller.inspect("account-a");
  const result = f.controller.lock();
  assert.equal(result.accountId, null);
  assert.equal(f.controller.snapshot().accountId, null);
  assert.deepEqual(f.events.slice(-2), [["recovery.lock"], ["app.lock"]]);
});

test("concurrent onboarding operations are serialized", async () => {
  const f = fixture();
  await f.controller.inspect("account-a");
  let release;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  f.controller = sandbox.MyPlannerE2EEOnboarding.createOnboardingController({
    app: {
      ...{
        restore: async () => ({ status: "unlocked" }),
        unlock: async () => ({ status: "unlocked" }),
        lock() {},
        snapshot: () => ({ status: "locked" })
      }
    },
    recovery: {
      ...{
        lock() {}, snapshot: () => ({}), inspect: async () => ({}),
        startSetup: async () => { started(); await new Promise(resolve => { release = resolve; }); return {}; },
        resumeSetup: async () => ({}), resumeAfterReload: async () => ({}),
        confirmRecoverySaved: async () => ({}), recover: async () => ({})
      }
    }
  });
  const first = f.controller.startSetup("account-a", "password");
  await start;
  await assert.rejects(() => f.controller.resumeAfterReload("account-a", "password"), /already in progress/);
  release();
  await first;
});
