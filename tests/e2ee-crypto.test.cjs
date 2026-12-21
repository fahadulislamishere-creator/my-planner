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

test("requires a bounded non-empty string account identity for encryption", async () => {
  const key = await e2ee.importDataKey(e2ee.createDataKeyMaterial());
  for (const invalidId of ["", "   ", null, 42, "x".repeat(257)]) {
    await assert.rejects(() => e2ee.encryptPlannerState(key, invalidId, sampleState()), /account/i);
    await assert.rejects(() => e2ee.decryptPlannerState(key, invalidId, {
      format: "my-planner-e2ee", version: 1, iv: "AAAAAAAAAAAAAAAA", ciphertext: "AAAAAAAAAAAAAAAAAAAAAA=="
    }), /account/i);
    await assert.rejects(() => e2ee.wrapDataKey(key, invalidId, new Uint8Array(32)), /account/i);
  }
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

const testKdfParams = {
  name: "argon2id", version: 19, memorySize: 19456,
  iterations: 2, parallelism: 1, hashLength: 32
};
const testArgon2id = async (password, salt, params) => {
  assert.equal(params.hashLength, 32);
  return new Uint8Array(32).fill(password.charCodeAt(0) ^ salt[0]);
};


test("creates a high-entropy recovery code and wraps the account DEK independently of password", async () => {
  const rawDataKey = e2ee.createDataKeyMaterial();
  const recoveryKey = e2ee.createRecoveryKeyMaterial();
  const code = e2ee.exportRecoveryKeyCode(recoveryKey);
  assert.equal(code.length, 44);
  const imported = e2ee.importRecoveryKeyCode(code);
  assert.deepEqual([...imported], [...recoveryKey]);

  const envelope = await e2ee.createRecoveryKeyEnvelope("user-a", rawDataKey, recoveryKey);
  assert.equal(envelope.format, "my-planner-recovery-key-envelope");
  const recovered = await e2ee.openRecoveryKeyEnvelope("user-a", imported, envelope);
  assert.equal(recovered.extractable, false);

  const expected = await e2ee.importDataKey(rawDataKey);
  const state = sampleState();
  const encrypted = await e2ee.encryptPlannerState(expected, "user-a", state);
  assert.deepEqual(
    JSON.parse(JSON.stringify(await e2ee.decryptPlannerState(recovered, "user-a", encrypted))),
    state
  );
  await assert.rejects(() => e2ee.openRecoveryKeyEnvelope("user-b", imported, envelope));
  const wrong = e2ee.createRecoveryKeyMaterial();
  await assert.rejects(() => e2ee.openRecoveryKeyEnvelope("user-a", wrong, envelope));
  assert.throws(() => e2ee.importRecoveryKeyCode("AQIDBA=="), /length/i);
  rawDataKey.fill(0); recoveryKey.fill(0); imported.fill(0); wrong.fill(0);
});

test("wraps a pending recovery key with the login password and reconstructs the same code", async () => {
  const recoveryKey = e2ee.createRecoveryKeyMaterial();
  const originalCode = e2ee.exportRecoveryKeyCode(recoveryKey);
  const envelope = await e2ee.createPendingRecoveryKeyEnvelope(
    "correct horse", "user-a", recoveryKey, testArgon2id, testKdfParams
  );
  assert.equal(envelope.format, "my-planner-pending-recovery-key-envelope");
  assert.notEqual(envelope.format, "my-planner-key-envelope");
  assert.equal(envelope.kdf.name, "argon2id");
  assert.equal(atob(envelope.kdf.salt).length, 16);

  const reopened = await e2ee.openPendingRecoveryKeyEnvelope(
    "correct horse", "user-a", envelope, testArgon2id
  );
  assert.deepEqual([...reopened], [...recoveryKey]);
  assert.equal(e2ee.exportRecoveryKeyCode(reopened), originalCode);
  reopened.fill(0);
  assert.equal(reopened.every(byte => byte === 0), true);

  await assert.rejects(() => e2ee.openPendingRecoveryKeyEnvelope(
    "wrong password", "user-a", envelope, testArgon2id
  ));
  await assert.rejects(() => e2ee.openPendingRecoveryKeyEnvelope(
    "correct horse", "user-b", envelope, testArgon2id
  ));
  await assert.rejects(() => e2ee.openPendingRecoveryKeyEnvelope(
    "correct horse", "user-a", { ...envelope, format: "my-planner-key-envelope" }, testArgon2id
  ), /unsupported/i);
  await assert.rejects(() => e2ee.openPendingRecoveryKeyEnvelope(
    "correct horse", "user-a", { ...envelope, kdf: { ...envelope.kdf, memorySize: 1 } }, testArgon2id
  ), /parameters/i);
  recoveryKey.fill(0);
});

test("rejects invalid pending recovery key input before running Argon2id", async () => {
  let invoked = false;
  const provider = async () => { invoked = true; return new Uint8Array(32); };
  await assert.rejects(() => e2ee.createPendingRecoveryKeyEnvelope(
    "password", "user-a", new Uint8Array(31), provider, testKdfParams
  ), /recovery key material/i);
  await assert.rejects(() => e2ee.createPendingRecoveryKeyEnvelope(
    "password", " ", new Uint8Array(32), provider, testKdfParams
  ), /account identity/i);
  assert.equal(invoked, false);
});

test("requires an injected Argon2id provider and never silently downgrades", async () => {
  await assert.rejects(
    () => e2ee.derivePasswordWrappingKey("password", new Uint8Array(16)),
    /locally bundled Argon2id/
  );
  const key = await e2ee.derivePasswordWrappingKey(
    "password", new Uint8Array(16), async () => new Uint8Array(32).fill(7), testKdfParams
  );
  assert.equal(key.extractable, false);
  await assert.rejects(
    () => e2ee.derivePasswordWrappingKey(
      "password", new Uint8Array(16), async () => new Uint8Array(16), testKdfParams
    ),
    /invalid key/
  );
});

test("stores bounded Argon2id parameters and opens a password-wrapped DEK", async () => {
  const rawDataKey = e2ee.createDataKeyMaterial();
  const envelope = await e2ee.createPasswordKeyEnvelope(
    "correct horse", "user-a", rawDataKey, testArgon2id, testKdfParams
  );
  const secondEnvelope = await e2ee.createPasswordKeyEnvelope(
    "correct horse", "user-a", rawDataKey, testArgon2id, testKdfParams
  );
  assert.notEqual(envelope.kdf.salt, secondEnvelope.kdf.salt);
  assert.equal(envelope.kdf.name, "argon2id");
  assert.equal(envelope.kdf.version, 19);
  assert.equal(envelope.kdf.hashLength, 32);
  assert.equal(atob(envelope.kdf.salt).length, 16);
  const opened = await e2ee.openPasswordKeyEnvelope(
    "correct horse", "user-a", envelope, testArgon2id
  );
  assert.equal(opened.extractable, false);
  await assert.rejects(
    () => e2ee.openPasswordKeyEnvelope("wrong password", "user-a", envelope, testArgon2id)
  );
  await assert.rejects(
    () => e2ee.openPasswordKeyEnvelope("correct horse", "user-b", envelope, testArgon2id)
  );
  rawDataKey.fill(0);
});

test("rejects unsafe Argon2id work factors before invoking the provider", async () => {
  let invoked = false;
  const provider = async () => { invoked = true; return new Uint8Array(32); };
  await assert.rejects(
    () => e2ee.createPasswordKeyEnvelope(
      "password", "user-a", e2ee.createDataKeyMaterial(), provider,
      { ...testKdfParams, memorySize: 65537 }
    ),
    /Invalid or unsupported Argon2id parameters/
  );
  await assert.rejects(
    () => e2ee.createPasswordKeyEnvelope(
      "password", "user-a", e2ee.createDataKeyMaterial(), provider,
      { ...testKdfParams, memorySize: 8192 }
    ),
    /Invalid or unsupported Argon2id parameters/
  );
  assert.equal(invoked, false);
});

test("rejects invalid account context before expensive password KDF work", async () => {
  let invoked = false;
  const provider = async () => {
    invoked = true;
    return new Uint8Array(32).fill(3);
  };
  const rawDataKey = e2ee.createDataKeyMaterial();
  await assert.rejects(
    () => e2ee.createPasswordKeyEnvelope(
      "password", " ", rawDataKey, provider, testKdfParams
    ),
    /valid account identity/i
  );
  assert.equal(invoked, false);

  const validEnvelope = await e2ee.createPasswordKeyEnvelope(
    "password", "user-a", rawDataKey, provider, testKdfParams
  );
  invoked = false;
  await assert.rejects(
    () => e2ee.openPasswordKeyEnvelope(
      "password", "x".repeat(257), validEnvelope, provider
    ),
    /valid account identity/i
  );
  assert.equal(invoked, false);
  rawDataKey.fill(0);
});

test("rejects malformed base64, invalid GCM nonce lengths, and malformed key salts", async () => {
  const key = await e2ee.importDataKey(e2ee.createDataKeyMaterial());
  const valid = await e2ee.encryptPlannerState(key, "user-a", sampleState());
  await assert.rejects(() => e2ee.decryptPlannerState(key, "user-a", {
    ...valid, iv: "not-base64!"
  }), /base64/i);
  await assert.rejects(() => e2ee.decryptPlannerState(key, "user-a", {
    ...valid, iv: "AQIDBA=="
  }), /nonce or ciphertext length/i);
  const malformedSalt = {
    format: "my-planner-key-envelope", version: 1,
    iv: valid.iv, ciphertext: valid.ciphertext,
    kdf: { ...testKdfParams, salt: "AQIDBA==" }
  };
  await assert.rejects(() => e2ee.openPasswordKeyEnvelope(
    "password", "user-a", malformedSalt, testArgon2id
  ), /salt length/i);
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
  await e2ee.derivePasswordWrappingKey("password", new Uint8Array(16), async () => valid, testKdfParams);
  assert.equal(valid.every(byte => byte === 0), true);
  const invalid = new Uint8Array(16).fill(9);
  await assert.rejects(() => e2ee.derivePasswordWrappingKey(
    "password", new Uint8Array(16), async () => invalid, testKdfParams
  ), /invalid key/);
  assert.equal(invalid.every(byte => byte === 0), true);
});

test("validates account identity before any device-key database operation", async () => {
  for (const invalidId of ["", "   ", null, 42, "x".repeat(257)]) {
    await assert.rejects(() => e2ee.storeDeviceKey(invalidId, null), /account/i);
    await assert.rejects(() => e2ee.loadDeviceKey(invalidId), /account/i);
    await assert.rejects(() => e2ee.removeDeviceKey(invalidId), /account/i);
  }
});

test("refuses extractable or non-AES device keys before touching IndexedDB", async () => {
  const extractableAes = await webcrypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]
  );
  await assert.rejects(
    () => e2ee.storeDeviceKey("user-a", extractableAes),
    /valid non-extractable AES-256-GCM/
  );
  const nonExtractableHmac = await webcrypto.subtle.importKey(
    "raw", new Uint8Array(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
  await assert.rejects(
    () => e2ee.storeDeviceKey("user-a", nonExtractableHmac),
    /valid non-extractable AES-256-GCM/
  );
});
