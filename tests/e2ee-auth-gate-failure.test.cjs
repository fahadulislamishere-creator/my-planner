const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Promise };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-auth-gate.js", "utf8"), sandbox, { filename: "e2ee-auth-gate.js" });
const createAuthGate = sandbox.MyPlannerE2EEAuthGate.createAuthGate;

function makeSession() {
  let status = "locked";
  return {
    snapshot: () => ({ status }),
    restore: async id => { status = "unlocked"; return { status, userId: id }; },
    unlock: async id => { status = "unlocked"; return { status, userId: id }; },
    initialize: async id => ({ session: { status: "unlocked" }, passwordEnvelope: { accountId: id } }),
    lock: () => { status = "locked"; }
  };
}

test("failed planner-load callback revokes a restored device key", async () => {
  const session = makeSession();
  const gate = createAuthGate({ session, fetchPasswordEnvelope: async () => null,
    persistPasswordEnvelope: async () => {}, onUnlocked: async () => { throw new Error("Planner load failed."); } });
  const state = await gate.restore("acct");
  assert.equal(state.status, "error");
  assert.equal(session.snapshot().status, "locked");
});

test("failed planner-load callback revokes the password-unlocked key", async () => {
  const session = makeSession();
  const gate = createAuthGate({ session, fetchPasswordEnvelope: async id => ({ accountId: id }),
    persistPasswordEnvelope: async () => {}, onUnlocked: async () => { throw new Error("Planner load failed."); } });
  const state = await gate.unlock("acct", "pw");
  assert.equal(state.status, "error");
  assert.equal(session.snapshot().status, "locked");
});
