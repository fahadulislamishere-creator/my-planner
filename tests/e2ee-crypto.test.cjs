const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const sandbox = {
  crypto: webcrypto,
  TextEncoder,
  TextDecoder,
  Uint8Array,
  ArrayBuffer,
  btoa: value => Buffer.from(value, "binary").toString("base64"),
  atob: value => Buffer.from(value, "base64").toString("binary"),
};
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-crypto.js", "utf8"), sandbox, { filename: "e2ee-crypto.js" });
const e2ee = sandbox.MyPlannerE2EE;

const sampleState = () => ({
  tasks: [{ id: "t1", title: "Private task", done: false }],
  settings: { theme: "light" },
});

test("encrypts and decrypts planner state for the matching account", async () => {
  const raw = e2ee.createDataKeyMaterial();
  assert.equal(raw.byteLength, 32);
  const key = await e2ee.importDataKey(raw);
  raw.fill(0);
  const state = sampleState();
  const envelope = await e2ee.encryptPlannerState(key, "user-a", state);
  assert.equal(envelope.format, "my-planner-e2ee");
  assert.deepEqual(JSON.parse(JSON.stringify(await e2ee.decryptPlannerState(key, "user-a", envelope))), state);
});

test("uses a fresh nonce for each encryption", async () => {
  const raw = e2ee.createDataKeyMaterial();
  const key = await e2ee.importDataKey(raw);
  const a = await e2ee.encryptPlannerState(key, "user-a", sampleState());
  const b = await e2ee.encryptPlannerState(key, "user-a", sampleState());
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
});

test("rejects ciphertext modified after encryption", async () => {
  const key = await e2ee.importDataKey(e2ee.createDataKeyMaterial());
  const envelope = await e2ee.encryptPlannerState(key, "user-a", sampleState());
  const changed = { ...envelope, ciphertext: envelope.ciphertext.slice(0, -4) + "AAAA" };
  await assert.rejects(() => e2ee.decryptPlannerState(key, "user-a", changed));
});

test("binds planner ciphertext to the account identity", async () => {
  const key = await e2ee.importDataKey(e2ee.createDataKeyMaterial());
  const envelope = await e2ee.encryptPlannerState(key, "user-a", sampleState());
  await assert.rejects(() => e2ee.decryptPlannerState(key, "user-b", envelope));
});

test("wraps and unwraps a data key without making the imported key extractable", async () => {
  const wrappingKey = await e2ee.importDataKey(e2ee.createDataKeyMaterial());
  const rawDataKey = e2ee.createDataKeyMaterial();
  const envelope = await e2ee.wrapDataKey(wrappingKey, "user-a", rawDataKey);
  const unwrapped = await e2ee.unwrapDataKey(wrappingKey, "user-a", envelope);
  assert.equal(unwrapped.extractable, false);
  const expected = await e2ee.importDataKey(rawDataKey);
  const state = sampleState();
  const encrypted = await e2ee.encryptPlannerState(expected, "user-a", state);
  assert.deepEqual(JSON.parse(JSON.stringify(await e2ee.decryptPlannerState(unwrapped, "user-a", encrypted))), state);
  rawDataKey.fill(0);
});

test("rejects a wrapped key opened for another account", async () => {
  const wrappingKey = await e2ee.importDataKey(e2ee.createDataKeyMaterial());
  const envelope = await e2ee.wrapDataKey(wrappingKey, "user-a", e2ee.createDataKeyMaterial());
  await assert.rejects(() => e2ee.unwrapDataKey(wrappingKey, "user-b", envelope));
});

test("requires an injected Argon2id provider and never silently downgrades", async () => {
  await assert.rejects(
    () => e2ee.derivePasswordWrappingKey("password", new Uint8Array(16)),
    /locally bundled Argon2id/
  );
  const key = await e2ee.derivePasswordWrappingKey(
    "password",
    new Uint8Array(16),
    async () => new Uint8Array(32).fill(7)
  );
  assert.equal(key.extractable, false);
  await assert.rejects(
    () => e2ee.derivePasswordWrappingKey("password", new Uint8Array(16), async () => new Uint8Array(16)),
    /invalid key/
  );
});

test("rejects malformed planner states and unsupported envelope versions", async () => {
  const key = await e2ee.importDataKey(e2ee.createDataKeyMaterial());
  await assert.rejects(() => e2ee.encryptPlannerState(key, "user-a", { tasks: "not-an-array" }));
  await assert.rejects(() => e2ee.decryptPlannerState(key, "user-a", {
    format: "my-planner-e2ee", version: 99, iv: "AA==", ciphertext: "AA=="
  }), /Unsupported encrypted planner format/);
});

test("zeroizes temporary Argon2id output after importing or rejecting it", async () => {
  const valid = new Uint8Array(32).fill(9);
  await e2ee.derivePasswordWrappingKey("password", new Uint8Array(16), async () => valid);
  assert.equal(valid.every(byte => byte === 0), true);
  const invalid = new Uint8Array(16).fill(9);
  await assert.rejects(() => e2ee.derivePasswordWrappingKey(
    "password", new Uint8Array(16), async () => invalid
  ), /invalid key/);
  assert.equal(invalid.every(byte => byte === 0), true);
});
