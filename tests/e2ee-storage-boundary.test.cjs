const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-storage-boundary.js", "utf8"), sandbox);

function fixture() {
  const calls = [];
  let available = true;
  const encryptedFixtures = new Map();
  let nextCiphertext = 0;
  const crypto = {
    encryptPlannerState: async (key, id, state) => {
      calls.push(["encrypt", id]);
      const ciphertext = "opaque-test-ciphertext-" + (++nextCiphertext);
      encryptedFixtures.set(ciphertext, JSON.parse(JSON.stringify(state)));
      return { ciphertext };
    },
    decryptPlannerState: async (key, id, envelope) => {
      calls.push(["decrypt", id]);
      const value = encryptedFixtures.get(envelope.ciphertext);
      if (!value) throw new Error("Unknown test ciphertext");
      return JSON.parse(JSON.stringify(value));
    }
  };
  const boundary = sandbox.MyPlannerE2EEStorage.createStorageBoundary({
    crypto,
    getKey: async id => available ? { accountId: id } : null
  });
  return { boundary, calls, lock() { available = false; } };
}

test("local and cloud records are encrypted independently through the same fail-closed boundary", async () => {
  const f = fixture();
  const state = { tasks: [{ title: "private planner entry" }] };
  const cloud = await f.boundary.sealForCloud("account-a", state);
  const local = await f.boundary.sealForLocalCache("account-a", state);
  assert.equal(cloud.format, "my-planner-encrypted-planner-data");
  assert.equal(cloud.accountId, "account-a");
  assert.equal(JSON.stringify(cloud).includes("private planner entry"), false);
  assert.equal(f.boundary.isEncryptedRecord(cloud), true);
  assert.deepEqual(await f.boundary.openFromCloud("account-a", cloud), state);
  assert.deepEqual(await f.boundary.openFromLocalCache("account-a", local), state);
  assert.equal(f.calls.filter(x => x[0] === "encrypt").length, 2);
});

test("plaintext legacy rows and cross-account ciphertext are rejected without fallback", async () => {
  const f = fixture();
  const plaintext = { tasks: [{ title: "legacy plaintext" }] };
  await assert.rejects(() => f.boundary.openFromCloud("account-a", plaintext), /Unsupported, plaintext/);
  const encrypted = await f.boundary.sealForCloud("account-a", plaintext);
  await assert.rejects(() => f.boundary.openFromCloud("account-b", encrypted), /wrong-account/);
  assert.equal(f.calls.filter(x => x[0] === "decrypt").length, 0);
});

test("locked account cannot write or read planner state", async () => {
  const f = fixture();
  f.lock();
  await assert.rejects(() => f.boundary.sealForCloud("account-a", { tasks: [] }), /locked/);
  const record = { format: "my-planner-encrypted-planner-data", version: 1, accountId: "account-a", envelope: {} };
  await assert.rejects(() => f.boundary.openFromLocalCache("account-a", record), /locked/);
  assert.equal(f.calls.length, 0);
});

test("invalid account identifiers and malformed state are rejected before crypto", async () => {
  const f = fixture();
  await assert.rejects(() => f.boundary.sealForCloud("", { tasks: [] }), /account identity/);
  await assert.rejects(() => f.boundary.sealForCloud("account-a", []), /state must be an object/);
  assert.equal(f.calls.length, 0);
});
