const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Promise };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-onboarding-coordinator.js", "utf8"), sandbox);

function fixture() {
  const calls = [];
  let recoveryStatus = "new-account";
  let appStatus = "locked";
  let challenge = [1, 3];
  const recovery = {
    inspect: async id => ({ status: recoveryStatus, accountId: id }),
    startSetup: async id => { recoveryStatus = "awaiting-recovery-confirmation"; return { status: recoveryStatus, canSync: false }; },
    resumeAfterReload: async id => ({ status: "awaiting-recovery-confirmation", canSync: false }),
    getRecoveryCode: () => "ABCD1234",
    getConfirmationChallenge: () => challenge,
    confirmRecoverySaved: async () => { recoveryStatus = "ready"; return { status: "ready", canSync: true }; },
    recover: async () => { recoveryStatus = "ready"; return { status: "ready", canSync: true }; },
    lock: () => { calls.push("recovery.lock"); recoveryStatus = "locked"; }
  };
  const app = {
    restore: async id => { calls.push("app.restore:" + id); if (recoveryStatus === "ready") appStatus = "unlocked"; return { status: appStatus }; },
    unlock: async id => { calls.push("app.unlock:" + id); appStatus = "unlocked"; return { status: appStatus }; },
    lock: () => { calls.push("app.lock"); appStatus = "locked"; },
    snapshot: () => ({ status: appStatus })
  };
  return { coordinator: sandbox.MyPlannerE2EEOnboarding.createOnboardingCoordinator({ app, recovery }), calls, recovery, app };
}

test("new account setup never reports sync ready before recovery confirmation", async () => {
  const f = fixture();
  const result = await f.coordinator.startSetup("acct-a", "password");
  assert.equal(result.status, "awaiting-recovery-confirmation");
  assert.equal(result.canSync, false);
  assert.equal(f.coordinator.getRecoveryCode(), "ABCD1234");
  assert.deepEqual(Array.from(f.coordinator.getConfirmationChallenge()), [1, 3]);
});

test("recovery confirmation restores the app device key before reporting ready", async () => {
  const f = fixture();
  await f.coordinator.startSetup("acct-a", "password");
  const ready = await f.coordinator.confirmRecoverySaved("BD");
  assert.equal(ready.status, "ready");
  assert.equal(ready.canSync, true);
  assert.ok(f.calls.includes("app.restore:acct-a"));
});

test("recovery code path must restore app session before planner access is enabled", async () => {
  const f = fixture();
  const ready = await f.coordinator.recover("acct-a", "VALID-CODE");
  assert.equal(ready.status, "ready");
  assert.ok(f.calls.includes("app.restore:acct-a"));
});

test("failed app restore after recovery confirmation remains locked", async () => {
  const f = fixture();
  await f.coordinator.startSetup("acct-a", "password");
  f.app.restore = async () => ({ status: "locked", error: "device key unavailable" });
  const result = await f.coordinator.confirmRecoverySaved("BD");
  assert.equal(result.status, "error");
  assert.equal(result.canSync, false);
  assert.ok(f.calls.includes("app.lock"));
});

test("account switch locks both controllers before inspecting the next account", async () => {
  const f = fixture();
  await f.coordinator.unlock("acct-a", "password");
  f.calls.length = 0;
  await f.coordinator.inspect("acct-b");
  assert.deepEqual(f.calls.slice(0, 2), ["app.lock", "recovery.lock"]);
});

test("sign-out clears coordinator state and locks both underlying controllers", async () => {
  const f = fixture();
  await f.coordinator.unlock("acct-a", "password");
  const result = f.coordinator.signOut();
  assert.equal(result.status, "locked");
  assert.equal(result.accountId, null);
  assert.equal(result.canSync, false);
  assert.equal(f.calls.at(-2), "recovery.lock");
  assert.equal(f.calls.at(-1), "app.lock");
});

test("stale recovery completion after account switch cannot unlock previous account", async () => {
  const f = fixture();
  let finish;
  f.recovery.recover = () => new Promise(resolve => { finish = resolve; });
  const pending = f.coordinator.recover("acct-a", "VALID-CODE");
  await Promise.resolve();
  await f.coordinator.inspect("acct-b");
  finish({ status: "ready", canSync: true });
  const result = await pending;
  assert.equal(result.accountId, "acct-b");
  assert.notEqual(result.status, "ready");
  assert.equal(f.calls.includes("app.restore:acct-a"), false);
});

test("stale same-account inspection cannot overwrite a newer setup state", async () => {
  const f = fixture();
  let finish;
  f.recovery.inspect = () => new Promise(resolve => { finish = resolve; });
  const stale = f.coordinator.inspect("acct-a");
  await Promise.resolve();
  const newer = await f.coordinator.startSetup("acct-a", "password");
  finish({ status: "new-account" });
  const oldResult = await stale;
  assert.equal(newer.status, "awaiting-recovery-confirmation");
  assert.equal(oldResult.status, "awaiting-recovery-confirmation");
  assert.equal(f.coordinator.snapshot().canSync, false);
});
