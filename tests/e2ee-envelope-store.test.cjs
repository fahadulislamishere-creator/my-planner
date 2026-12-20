const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Promise, JSON, Array };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-envelope-store.js", "utf8"), sandbox, { filename: "e2ee-envelope-store.js" });
const createStore = sandbox.MyPlannerE2EEEnvelopeStore.createEnvelopeStore;
const clone = x => x == null ? null : JSON.parse(JSON.stringify(x));
const initial = () => ({
  passwordEnvelope: { format: "my-planner-key-envelope", version: 1, iv: "iv-pw", ciphertext: "pw-ciphertext", kdf: { name: "argon2id" } },
  recoveryEnvelope: { format: "my-planner-recovery-key-envelope", version: 1, iv: "iv-rec", ciphertext: "recovery-ciphertext" },
  pendingRecoveryKeyEnvelope: { format: "my-planner-pending-recovery-key-envelope", version: 1, iv: "iv-pend", ciphertext: "pending-ciphertext", kdf: { name: "argon2id" } },
  setupStatus: "pending"
});

function fakeRepository() {
  const rows = new Map();
  return {
    rows,
    async read(id) { return clone(rows.get(id) || null); },
    async insertIfAbsent(id, row) {
      if (rows.has(id)) return null; // mirrors a unique user_id constraint
      rows.set(id, clone(row));
      return clone(row);
    },
    async confirmPending(id, expected) {
      const row = rows.get(id);
      if (!row || row.setupStatus !== "pending" ||
          JSON.stringify(row.pendingRecoveryKeyEnvelope) !== JSON.stringify(expected)) return null;
      row.setupStatus = "confirmed";
      row.pendingRecoveryKeyEnvelope = null;
      return clone(row);
    }
  };
}

test("creates and reads a pending envelope without replacing existing setup", async () => {
  const repo = fakeRepository(), store = createStore(repo), input = initial();
  const created = await store.createSetup("user-a", input);
  assert.equal(created.setupStatus, "pending");
  await assert.rejects(store.createSetup("user-a", input), /already exists/);
  assert.deepEqual(await store.readEnvelopes("user-a"), input);
});

test("account records remain isolated", async () => {
  const store = createStore(fakeRepository()), input = initial();
  await store.createSetup("user-a", input);
  assert.equal(await store.readEnvelopes("user-b"), null);
  await assert.rejects(store.confirmSetup("user-b", input.pendingRecoveryKeyEnvelope), /No E2EE setup/);
});

test("confirmation is conditional, clears pending material, and is retry-safe", async () => {
  const store = createStore(fakeRepository()), input = initial();
  await store.createSetup("user-a", input);
  const confirmed = await store.confirmSetup("user-a", input.pendingRecoveryKeyEnvelope);
  assert.equal(confirmed.setupStatus, "confirmed");
  assert.equal(confirmed.pendingRecoveryKeyEnvelope, null);
  const retry = await store.confirmSetup("user-a", input.pendingRecoveryKeyEnvelope);
  assert.equal(retry.setupStatus, "confirmed");
});

test("stale pending envelope is rejected without modifying record", async () => {
  const repo = fakeRepository(), store = createStore(repo), input = initial();
  await store.createSetup("user-a", input);
  await assert.rejects(store.confirmSetup("user-a", { format: "my-planner-pending-recovery-key-envelope", version: 1, iv: "iv-stale", ciphertext: "stale", kdf: { name: "argon2id" } }), /changed/);
  assert.equal((await store.readEnvelopes("user-a")).setupStatus, "pending");
});

test("concurrent create attempts allow only one winner", async () => {
  const store = createStore(fakeRepository()), input = initial();
  const outcomes = await Promise.allSettled([
    store.createSetup("user-a", input),
    store.createSetup("user-a", input)
  ]);
  assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter(x => x.status === "rejected").length, 1);
});

test("malformed records and missing repository methods fail closed", async () => {
  assert.throws(() => createStore({ read: async () => null }), /Missing envelope repository method/);
  const store = createStore({ ...fakeRepository(), read: async () => ({ passwordEnvelope: {}, recoveryEnvelope: {}, setupStatus: "pending" }) });
  await assert.rejects(store.readEnvelopes("user-a"), /Invalid password envelope/);
  await assert.rejects(store.readEnvelopes(" "), /valid account/);
});

test("rejects an object that is not a versioned ciphertext envelope", async () => {
  const store = createStore(fakeRepository());
  await assert.rejects(store.createSetup("user-a", {
    passwordEnvelope: { arbitrary: "plaintext" },
    recoveryEnvelope: { arbitrary: "plaintext" },
    pendingRecoveryKeyEnvelope: { arbitrary: "plaintext" }
  }), /Invalid password envelope/);
});

test("read-back validates every envelope, not only setup status", async () => {
  const malformed = [
    { passwordEnvelope: { arbitrary: "plain" }, recoveryEnvelope: initial().recoveryEnvelope,
      pendingRecoveryKeyEnvelope: initial().pendingRecoveryKeyEnvelope, setupStatus: "pending" },
    { passwordEnvelope: initial().passwordEnvelope, recoveryEnvelope: { format: "wrong", version: 1, iv: "i", ciphertext: "c" },
      pendingRecoveryKeyEnvelope: initial().pendingRecoveryKeyEnvelope, setupStatus: "pending" },
    { passwordEnvelope: initial().passwordEnvelope, recoveryEnvelope: initial().recoveryEnvelope,
      pendingRecoveryKeyEnvelope: { format: "wrong", version: 1, iv: "i", ciphertext: "c", kdf: {} }, setupStatus: "pending" }
  ];
  for (const row of malformed) {
    const store = createStore({
      async read() { return clone(row); },
      async insertIfAbsent() { return null; },
      async confirmPending() { return null; }
    });
    await assert.rejects(store.readEnvelopes("user-a"), /Invalid/);
  }
});

test("JSONB read-back with reordered object keys is accepted", async () => {
  const rows = new Map();
  const reorder = value => {
    if (Array.isArray(value)) return value.map(reorder);
    if (value && typeof value === "object") {
      const out = {};
      Object.keys(value).sort().reverse().forEach(k => { out[k] = reorder(value[k]); });
      return out;
    }
    return value;
  };
  const repo = {
    async read(id) { return clone(rows.get(id) || null); },
    async insertIfAbsent(id, row) {
      if (rows.has(id)) return null;
      const returned = reorder(row);
      rows.set(id, returned);
      return clone(returned);
    },
    async confirmPending(id, expected) {
      const row = rows.get(id);
      if (!row || row.setupStatus !== "pending" ||
          JSON.stringify(row.pendingRecoveryKeyEnvelope) !== JSON.stringify(reorder(expected))) return null;
      row.setupStatus = "confirmed";
      row.pendingRecoveryKeyEnvelope = null;
      return clone(row);
    }
  };
  const store = createStore(repo);
  const created = await store.createSetup("user-a", initial());
  assert.equal(created.setupStatus, "pending");
  assert.equal((await store.readEnvelopes("user-a")).passwordEnvelope.format, "my-planner-key-envelope");
});

test("confirmation passes the exact account and pending envelope to the atomic repository method", async () => {
  const base = fakeRepository(), calls = [];
  const repo = {
    read: base.read,
    insertIfAbsent: base.insertIfAbsent,
    async confirmPending(id, expected) {
      calls.push({ id, expected: clone(expected) });
      return base.confirmPending(id, expected);
    }
  };
  const store = createStore(repo), input = initial();
  await store.createSetup("user-a", input);
  await store.confirmSetup("user-a", input.pendingRecoveryKeyEnvelope);
  assert.deepEqual(calls, [{ id: "user-a", expected: input.pendingRecoveryKeyEnvelope }]);
});
