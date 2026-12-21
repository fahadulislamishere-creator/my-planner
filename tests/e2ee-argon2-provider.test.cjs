"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const hashwasm = require("hash-wasm");

const sandbox = { Uint8Array, Error, Object };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-argon2-provider.js", "utf8"), sandbox);
const providerFactory = sandbox.MyPlannerArgon2Provider;

const params = {
  iterations: 2,
  memorySize: 19456,
  parallelism: 1,
  hashLength: 32
};

test("pins the adapter contract to hash-wasm 4.13.0 and fails closed without runtime", () => {
  assert.equal(providerFactory.version, "4.13.0");
  assert.throws(() => providerFactory.createProvider({}), /runtime is unavailable/);
});

test("matches the upstream hash-wasm Argon2id known-answer vector", async () => {
  // Upstream hash-wasm test/argon2.test.ts vector: a / abcdefgh, m=16 KiB, t=2, p=1.
  // This is a package-level known-answer check, not an RFC 9106 conformance claim.
  const output = await hashwasm.argon2id({
    password: "a",
    salt: "abcdefgh",
    parallelism: 1,
    iterations: 2,
    memorySize: 16,
    hashLength: 16,
    outputType: "hex"
  });
  assert.equal(output, "f94aa50873d67fdd589d6774b87c0634");
});

test("derives a 32-byte Argon2id key with the pinned hash-wasm runtime", async () => {
  const derive = providerFactory.createProvider(hashwasm);
  const salt = new Uint8Array(16).fill(7);
  const first = await derive("planner-test-password", salt, params);
  const second = await derive("planner-test-password", salt, params);
  assert.equal(first instanceof Uint8Array, true);
  assert.equal(first.byteLength, 32);
  assert.deepEqual([...first], [...second]);
  const changed = await derive("different-password", salt, params);
  assert.notDeepEqual([...first], [...changed]);
  first.fill(0);
  second.fill(0);
  changed.fill(0);
});

test("rejects unsafe work factors before invoking the Argon2id runtime", async () => {
  let called = false;
  const derive = providerFactory.createProvider({
    argon2id: async () => { called = true; return new Uint8Array(32); }
  });
  await assert.rejects(() => derive("password", new Uint8Array(16), {
    ...params, memorySize: 1
  }), /work parameters/);
  assert.equal(called, false);
});

test("rejects an empty password and returns an output copy", async () => {
  const sharedOutput = new Uint8Array(32).fill(9);
  const derive = providerFactory.createProvider({
    argon2id: async () => sharedOutput
  });
  await assert.rejects(
    () => derive("", new Uint8Array(16), params),
    /password/
  );
  const result = await derive("password", new Uint8Array(16), params);
  assert.notEqual(result, sharedOutput);
  assert.deepEqual([...result], [...sharedOutput]);
  result.fill(0);
  assert.equal(sharedOutput[0], 9);
});

test("rejects malformed salt and malformed provider output", async () => {
  const derive = providerFactory.createProvider({
    argon2id: async () => new Uint8Array(16)
  });
  await assert.rejects(() => derive("password", new Uint8Array(8), params), /salt/);
  await assert.rejects(() => derive("password", new Uint8Array(16), params), /invalid key/);
});


test("connects the real Argon2id provider to the planner's AES-GCM key derivation", async () => {
  const cryptoSandbox = {
    crypto: webcrypto, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
    btoa: value => Buffer.from(value, "binary").toString("base64"),
    atob: value => Buffer.from(value, "base64").toString("binary")
  };
  cryptoSandbox.window = cryptoSandbox;
  vm.runInNewContext(fs.readFileSync("e2ee-crypto.js", "utf8"), cryptoSandbox);
  const e2ee = cryptoSandbox.MyPlannerE2EE;
  const derive = providerFactory.createProvider(hashwasm);
  const raw = e2ee.createDataKeyMaterial();
  const paramsForEnvelope = { name: "argon2id", version: 19, ...params };
  const envelope = await e2ee.createPasswordKeyEnvelope(
    "correct planner password", "provider-test-user", raw, derive, paramsForEnvelope
  );
  const opened = await e2ee.openPasswordKeyEnvelope(
    "correct planner password", "provider-test-user", envelope, derive
  );
  const originalKey = await e2ee.importDataKey(raw);
  const state = { tasks: [{ id: "argon-test", title: "round trip" }] };
  const encrypted = await e2ee.encryptPlannerState(originalKey, "provider-test-user", state);
  assert.deepEqual(
    JSON.parse(JSON.stringify(await e2ee.decryptPlannerState(opened, "provider-test-user", encrypted))),
    state
  );
  await assert.rejects(() => e2ee.openPasswordKeyEnvelope(
    "wrong password", "provider-test-user", envelope, derive
  ));
  raw.fill(0);
});


test("forwards an AbortSignal to the Argon2id provider", async () => {
  const cryptoSandbox = {
    crypto: webcrypto, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
    btoa: value => Buffer.from(value, "binary").toString("base64"),
    atob: value => Buffer.from(value, "base64").toString("binary")
  };
  cryptoSandbox.window = cryptoSandbox;
  vm.runInNewContext(fs.readFileSync("e2ee-crypto.js", "utf8"), cryptoSandbox);
  const signal = { aborted: false };
  let receivedSignal;
  const derive = async (_password, _salt, _params, forwardedSignal) => {
    receivedSignal = forwardedSignal;
    return new Uint8Array(32).fill(3);
  };
  const key = await cryptoSandbox.MyPlannerE2EE.derivePasswordWrappingKey(
    "password", new Uint8Array(16).fill(1), derive,
    { name: "argon2id", version: 19, ...params }, signal
  );
  assert.equal(key.algorithm.name, "AES-GCM");
  assert.equal(receivedSignal, signal);
});
