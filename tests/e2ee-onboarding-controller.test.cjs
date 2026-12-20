"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-onboarding-controller.js", "utf8"), sandbox);

function fixture() {
  const calls = [];
  let recoveryState = { status: "new-account", accountId: "acct-a", canSync: false, error: null };
  const recovery = {
    snapshot: () => recoveryState,
    async inspect(id) { recoveryState = { ...recoveryState, accountId: id }; return recoveryState; },
    async startSetup(id) {
      recoveryState = { status: "awaiting-recovery-confirmation", accountId: id, canSync: false, error: null };
      return recoveryState;
    },
    async resumeSetup(id) {
      recoveryState = { status: "awaiting-recovery-confirmation", accountId: id, canSync: false, error: null };
      return recoveryState;
    },
    getRecoveryCode() { calls.push("getRecoveryCode"); return "RECOVERY-CODE"; },
    getConfirmationChallenge() { return [2, 7]; },
    async confirmRecoverySaved() {
      recoveryState = { status: "ready", accountId: "acct-a", canSync: true, error: null };
      return recoveryState;
    },
    async recover(id) {
      recoveryState = { status: "ready", accountId: id, canSync: true, error: null };
      return recoveryState;
    },
    lock() { calls.push("recovery.lock"); }
  };
  const app = {
    async restore(id) { calls.push("app.restore:" + id); return { status: "unlocked", userId: id }; },
    async unlock(id) { calls.push("app.unlock:" + id); return { status: "unlocked", userId: id }; },
    lock() { calls.push("app.lock"); }
  };
  return { controller: sandbox.MyPlannerE2EEOnboarding.createOnboardingController({ recovery, app }), calls };
}

test("onboarding exposes recovery code and challenge only during pending setup", async () => {
  const f = fixture();
  const pending = await f.controller.startSetup("acct-a", "password");
  assert.equal(pending.recovery.status, "awaiting-recovery-confirmation");
  assert.equal(pending.recoveryCode, "RECOVERY-CODE");
  assert.deepEqual(Array.from(pending.confirmationChallenge), [2, 7]);
  assert.deepEqual(f.calls, ["getRecoveryCode"]);
});

test("confirmed setup restores the device key before marking the planner unlocked", async () => {
  const f = fixture();
  await f.controller.startSetup("acct-a", "password");
  const result = await f.controller.confirmRecoverySaved("XY");
  assert.equal(result.recovery.canSync, true);
  assert.equal(result.planner.status, "unlocked");
  assert.equal(f.controller.snapshot().status, "unlocked");
  assert.ok(f.calls.includes("app.restore:acct-a"));
});

test("recovery-code recovery stores the key before planner restore", async () => {
  const f = fixture();
  const result = await f.controller.recover("acct-b", "VALID-CODE");
  assert.equal(result.planner.status, "unlocked");
  assert.deepEqual(f.calls, ["app.restore:acct-b"]);
});

test("account lock clears both recovery and planner sessions", () => {
  const f = fixture();
  f.controller.lock();
  assert.deepEqual(f.calls, ["recovery.lock", "app.lock"]);
  assert.equal(f.controller.snapshot().status, "locked");
  assert.equal(f.controller.snapshot().accountId, null);
});

test("controller rejects incomplete dependencies and invalid account IDs", async () => {
  assert.throws(() => sandbox.MyPlannerE2EEOnboarding.createOnboardingController({}), /required/);
  const f = fixture();
  await assert.rejects(() => f.controller.inspect(" "), /account identity/);
});


test("late setup completion after lock cannot reopen the onboarding state", async () => {
  const f = fixture();
  let finish;
  f.controller; // Keep the same controller fixture used by the ordinary flow tests.
  const pending = new Promise(resolve => { finish = resolve; });
  // Replace the recovery operation with a deliberately delayed result.
  const recovery = {
    inspect: async id => ({ status: "new-account", accountId: id }),
    startSetup: async () => pending,
    resumeSetup: async () => pending,
    getRecoveryCode: () => { throw new Error("stale recovery code must not be exposed"); },
    getConfirmationChallenge: () => [1, 2],
    confirmRecoverySaved: async () => ({ status: "ready", canSync: true }),
    recover: async () => ({ status: "ready", canSync: true }),
    lock: () => {}
  };
  const app = { restore: async () => ({ status: "unlocked" }), unlock: async () => ({ status: "unlocked" }), lock: () => {} };
  const controller = sandbox.MyPlannerE2EEOnboarding.createOnboardingController({ recovery, app });
  const operation = controller.startSetup("acct-a", "password");
  controller.lock();
  finish({ status: "awaiting-recovery-confirmation", canSync: false });
  const result = await operation;
  assert.equal(result.status, "stale");
  assert.equal(controller.snapshot().status, "locked");
  assert.equal(controller.snapshot().accountId, null);
});

test("a delayed operation for a previous account cannot overwrite the current account state", async () => {
  const pending = [];
  const recovery = {
    inspect: async id => ({ status: "new-account", accountId: id }),
    startSetup: id => new Promise(resolve => pending.push(() => resolve({
      status: "awaiting-recovery-confirmation", accountId: id, canSync: false
    }))),
    resumeSetup: async id => ({ status: "new-account", accountId: id }),
    getRecoveryCode: () => "RECOVERY-CODE",
    getConfirmationChallenge: () => [1, 2],
    confirmRecoverySaved: async () => ({ status: "ready", canSync: true }),
    recover: async () => ({ status: "ready", canSync: true }),
    lock: () => {}
  };
  const app = { restore: async () => ({ status: "unlocked" }), unlock: async () => ({ status: "unlocked" }), lock: () => {} };
  const controller = sandbox.MyPlannerE2EEOnboarding.createOnboardingController({ recovery, app });
  const first = controller.startSetup("acct-a", "password");
  const second = controller.startSetup("acct-b", "password");
  pending[0]();
  assert.equal((await first).status, "stale");
  pending[1]();
  assert.equal((await second).recovery.accountId, "acct-b");
  assert.equal(controller.snapshot().accountId, "acct-b");
});
