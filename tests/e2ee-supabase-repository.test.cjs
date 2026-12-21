const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

const context = { console, globalThis: {} };
vm.createContext(context);
vm.runInContext(readFileSync("e2ee-supabase-repository.js", "utf8"), context);
const factory = context.globalThis.MyPlannerE2EESupabaseRepository;

function makeClient(response) {
  const calls = [];
  const builder = {
    select(value) { calls.push(["select", value]); return this; },
    insert(value) { calls.push(["insert", value]); return this; },
    update(value) { calls.push(["update", value]); return this; },
    eq(key, value) { calls.push(["eq", key, value]); return this; },
    maybeSingle() { calls.push(["maybeSingle"]); return Promise.resolve(response); }
  };
  return { client: {
    auth: { getUser: async () => ({ data: { user: { id: "user-a" } }, error: null }) },
    from(name) { calls.push(["from", name]); return builder; }
  }, calls };
}
const dbRow = {
  user_id: "user-a",
  password_envelope: { format: "password" },
  recovery_envelope: { format: "recovery" },
  pending_recovery_key_envelope: { format: "pending" },
  setup_status: "pending", envelope_version: 1, updated_at: "2026-01-01T00:00:00Z"
};

test("read maps database snake_case fields and scopes by account", async () => {
  const { client, calls } = makeClient({ data: dbRow, error: null });
  const row = await factory.createSupabaseRepository(client).read("user-a");
  assert.equal(row.userId, "user-a");
  assert.equal(row.setupStatus, "pending");
  assert.deepEqual(calls.slice(0, 3), [
    ["from", "planner_e2ee_keys"],
    ["select", "user_id,password_envelope,recovery_envelope,pending_recovery_key_envelope,setup_status,envelope_version,updated_at"],
    ["eq", "user_id", "user-a"]
  ]);
});

test("insert writes only envelope metadata and treats unique conflict as already exists", async () => {
  const input = {
    passwordEnvelope: { p: 1 }, recoveryEnvelope: { r: 1 },
    pendingRecoveryKeyEnvelope: { k: 1 }, setupStatus: "pending"
  };
  const success = makeClient({ data: dbRow, error: null });
  const saved = await factory.createSupabaseRepository(success.client).insertIfAbsent("user-a", input);
  assert.equal(saved.userId, "user-a");
  const insert = success.calls.find(x => x[0] === "insert")[1];
  assert.deepEqual(Object.keys(insert).sort(), [
    "envelope_version", "password_envelope", "recovery_envelope",
    "pending_recovery_key_envelope", "setup_status", "user_id"
  ].sort());
  assert.equal(insert.envelope_version, 1);
  const conflict = makeClient({ data: null, error: { code: "23505" } });
  assert.equal(await factory.createSupabaseRepository(conflict.client).insertIfAbsent("user-a", input), null);
});

test("confirmation is one conditional UPDATE with exact JSONB compare-and-set", async () => {
  const expected = { format: "pending", version: 1 };
  const { client, calls } = makeClient({ data: { ...dbRow, setup_status: "confirmed", pending_recovery_key_envelope: null }, error: null });
  const result = await factory.createSupabaseRepository(client).confirmPending("user-a", expected);
  assert.equal(result.setupStatus, "confirmed");
  assert.equal(calls.filter(x => x[0] === "update").length, 1);
  assert.deepEqual(calls.filter(x => x[0] === "eq"), [
    ["eq", "user_id", "user-a"],
    ["eq", "setup_status", "pending"],
    ["eq", "pending_recovery_key_envelope", JSON.stringify(expected)]
  ]);
});

test("zero-row compare-and-set is returned as null for fail-closed adapter handling", async () => {
  const { client } = makeClient({ data: null, error: null });
  assert.equal(await factory.createSupabaseRepository(client).confirmPending("user-a", { x: 1 }), null);
});

test("database errors propagate and missing client is rejected", async () => {
  assert.throws(() => factory.createSupabaseRepository(null), /authenticated Supabase client/);
  const { client } = makeClient({ data: null, error: { message: "denied" } });
  await assert.rejects(factory.createSupabaseRepository(client).read("user-a"), error => error.message === "denied");
});

test("refuses a requested account that differs from the authenticated Supabase user", async () => {
  const { client } = makeClient({ data: dbRow, error: null });
  client.auth.getUser = async () => ({ data: { user: { id: "user-b" } }, error: null });
  await assert.rejects(factory.createSupabaseRepository(client).read("user-a"), /does not match/);
});

test("rejects rows whose returned owner differs from the requested authenticated account", async () => {
  const wrongOwner = makeClient({ data: { ...dbRow, user_id: "user-b" }, error: null });
  await assert.rejects(factory.createSupabaseRepository(wrongOwner.client).read("user-a"), /different account/);
  const wrongInsertOwner = makeClient({ data: { ...dbRow, user_id: "user-b" }, error: null });
  await assert.rejects(factory.createSupabaseRepository(wrongInsertOwner.client).insertIfAbsent("user-a", {
    passwordEnvelope: { p: 1 }, recoveryEnvelope: { r: 1 },
    pendingRecoveryKeyEnvelope: { k: 1 }, setupStatus: "pending"
  }), /different account/);
  const wrongConfirmOwner = makeClient({ data: { ...dbRow, user_id: "user-b" }, error: null });
  await assert.rejects(factory.createSupabaseRepository(wrongConfirmOwner.client).confirmPending("user-a", { x: 1 }), /different account/);
});

test("requires authenticated-user verification and validates recovery setup state", async () => {
  const { client } = makeClient({ data: dbRow, error: null });
  delete client.auth;
  await assert.rejects(factory.createSupabaseRepository(client).read("user-a"), /verification is required/);
  const valid = makeClient({ data: dbRow, error: null });
  await assert.rejects(factory.createSupabaseRepository(valid.client).insertIfAbsent("user-a", {
    passwordEnvelope: { p: 1 }, recoveryEnvelope: { r: 1 },
    pendingRecoveryKeyEnvelope: null, setupStatus: "pending"
  }), /setup state is invalid/);
  await assert.rejects(factory.createSupabaseRepository(valid.client).confirmPending("user-a", []), /pending recovery envelope/);
  await assert.rejects(factory.createSupabaseRepository(valid.client).insertIfAbsent("user-a", {
    passwordEnvelope: [], recoveryEnvelope: { r: 1 },
    pendingRecoveryKeyEnvelope: { k: 1 }, setupStatus: "pending"
  }), /setup state is invalid/);
});
