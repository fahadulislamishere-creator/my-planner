"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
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

test("rejects malformed salt and malformed provider output", async () => {
  const derive = providerFactory.createProvider({
    argon2id: async () => new Uint8Array(16)
  });
  await assert.rejects(() => derive("password", new Uint8Array(8), params), /salt/);
  await assert.rejects(() => derive("password", new Uint8Array(16), params), /invalid key/);
});
