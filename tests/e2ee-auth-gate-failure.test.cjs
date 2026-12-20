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
  let account = null;
  return {
    snapshot: () => ({ status, userId: account }),
    restore: async id => { account = id; status = "locked"; return { status, userId: id }; },
    unlock: async (id, password, envelope) => {
      if (password !== "pw" || envelope.accountId !== id) throw new Error("Bad credentials.");
      account = id; status = "unlocked"; return { status, userId: id };
    },
    initialize: async (id, password) => {
      if (password !== "pw") throw new Error("Bad credentials.");
      account = id; status = "unlocked";
      return { session: { status }, passwordEnvelope: { accountId: id, wrapped: true } };
    },
    lock: () => { status = "locked"; account = null; }
  };
}

test("restored session stays locked until a device key is restored", async () => {
  const gate = createAuthGate({ session: makeSession(), fetchPasswordEnvelope: async () => null, persistPasswordEnvelope: async () => {} });
  const state = await gate.restore("acct");
  assert.equal(state.status, "locked");
  assert.equal(state.reason, "password-required");
});

test("password unlock fetches the account envelope before unlocking", async () => {
  let fetched = "";
  let unlocked = "";
  const gate = createAuthGate({
    session: makeSession(),
    fetchPasswordEnvelope: async id => { fetched = id; return { accountId: id }; },
    persistPasswordEnvelope: async () => {},
    onUnlocked: async id => { unlocked = id; }
  });
  const state = await gate.unlock("acct", "pw");
  assert.equal(state.status, "unlocked");
  assert.equal(fetched, "acct");
  assert.equal(unlocked, "acct");
});

test("missing envelope never silently initializes an existing account", async () => {
  let persisted = false;
  const gate = createAuthGate({ session: makeSession(), fetchPasswordEnvelope: async () => null,
    persistPasswordEnvelope: async () => { persisted = true; } });
  const state = await gate.unlock("legacy-acct", "pw");
  assert.equal(state.status, "error");
  assert.equal(persisted, false);
});

test("new-account initialization persists envelope before allowing planner load", async () => {
  const events = [];
  const gate = createAuthGate({
    session: makeSession(),
    fetchPasswordEnvelope: async () => null,
    persistPasswordEnvelope: async (id, envelope) => { events.push("persist:" + id + ":" + envelope.accountId); },
    onUnlocked: async id => { events.push("load:" + id); }
  });
  const state = await gate.initializeNewAccount("new-acct", "pw");
  assert.equal(state.status, "unlocked");
  assert.deepEqual(events, ["persist:new-acct:new-acct", "load:new-acct"]);
});

test("existing envelope blocks new-account initialization", async () => {
  const gate = createAuthGate({ session: makeSession(), fetchPasswordEnvelope: async id => ({ accountId: id }),
    persistPasswordEnvelope: async () => {} });
  const state = await gate.initializeNewAccount("acct", "pw");
  assert.equal(state.status, "error");
  assert.match(state.error, /already exists/);
});

test("sign-out invalidates a pending unlock and locks the session", async () => {
  let resolveEnvelope;
  const gate = createAuthGate({ session: makeSession(),
    fetchPasswordEnvelope: () => new Promise(resolve => { resolveEnvelope = resolve; }),
    persistPasswordEnvelope: async () => {} });
  const pending = gate.unlock("acct", "pw");
  await Promise.resolve();
  gate.signOut();
  resolveEnvelope({ accountId: "acct" });
  const result = await pending;
  assert.equal(result.status, "locked");
  assert.equal(result.userId, null);
});


test("failed planner-load callback revokes a restored device key", async () => {
  const session = makeSession();
  const gate = createAuthGate({ session,
    fetchPasswordEnvelope: async () => null,
    persistPasswordEnvelope: async () => {},
    onUnlocked: async () => { throw new Error("Planner load failed."); }
  });
  // Simulate a device restore that succeeds before the planner callback fails.
  session.restore = async id => { return session.unlock(id, "pw", { accountId: id }); };
  const state = await gate.restore("acct");
  assert.equal(state.status, "error");
  assert.equal(session.snapshot().status, "locked");
});

test("failed password-unlock callback revokes the unlocked key", async () => {
  const session = makeSession();
  const gate = createAuthGate({ session,
    fetchPasswordEnvelope: async id => ({ accountId: id }),
    persistPasswordEnvelope: async () => {},
    onUnlocked: async () => { throw new Error("Planner load failed."); }
  });
  const state = await gate.unlock("acct", "pw");
  assert.equal(state.status, "error");
  assert.equal(session.snapshot().status, "locked");
});
