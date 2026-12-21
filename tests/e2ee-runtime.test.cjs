"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function fixture() {
  const calls = [];
  const sandbox = {
    Object, Error, Array, Promise,
    localStorage: { getItem() {}, setItem() {} },
    MyPlannerE2EE: {},
    MyPlannerArgon2WorkerProvider: {
      createWorkerProvider(url, options) {
        calls.push(["worker", url, options]);
        return async () => new Uint8Array(32);
      }
    },
    MyPlannerE2EESupabaseRepository: {
      createSupabaseRepository(db) {
        calls.push(["repository", db]);
        return { read() {} };
      }
    },
    MyPlannerE2EEApp: {
      createAppController(options) {
        calls.push(["app", options]);
        return { restore() {}, unlock() {}, lock() { calls.push(["app-lock"]); }, snapshot() { return {}; } };
      }
    },
    MyPlannerE2EERecoveryController: {
      createRecoveryController(options) {
        calls.push(["recovery", options]);
        return {
          inspect() {}, startSetup() {}, resumeSetup() {}, resumeAfterReload() {},
          confirmRecoverySaved() {}, recover() {}, lock() { calls.push(["recovery-lock"]); },
          snapshot() { return {}; }
        };
      }
    },
    MyPlannerE2EEOnboarding: {
      createOnboardingController({ app, recovery, migration }) {
        calls.push(["onboarding", app, recovery]);
        return { lock() { recovery.lock(); app.lock(); return {}; } };
      }
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(fs.readFileSync("e2ee-runtime.js", "utf8"), sandbox);
  return { sandbox, calls };
}

test("runtime wires the same-origin Worker, repository, app, recovery and onboarding", () => {
  const { sandbox, calls } = fixture();
  const db = {}, storage = {}, onUnlocked = () => {};
  const runtime = sandbox.MyPlannerE2EERuntime.createRuntime({
    db, storage, workerUrl: "/planner/vendor/argon2-browser/argon2-worker.js",
    kdfParams: { name: "argon2id", version: 19, memorySize: 19456, iterations: 2, parallelism: 1, hashLength: 32 },
    onUnlocked, Worker: function FakeWorker() {}
  });
  assert.deepEqual(calls.map(x => x[0]), ["worker", "repository", "app", "recovery", "onboarding"]);
  assert.equal(calls[0][1], "/planner/vendor/argon2-browser/argon2-worker.js");
  assert.equal(calls[2][1].argon2id, runtime.argon2id);
  assert.equal(calls[2][1].kdfParams.iterations, 2);
  assert.equal(calls[3][1].argon2id, runtime.argon2id);
  assert.equal(calls[3][1].kdfParams.iterations, 2);
  assert.equal(typeof runtime.onboarding, "object");
});

test("runtime refuses to construct without explicit KDF parameters or unlocked handoff", () => {
  const { sandbox } = fixture();
  assert.throws(() => sandbox.MyPlannerE2EERuntime.createRuntime({
    db: {}, storage: {}, workerUrl: "/worker.js", onUnlocked() {}
  }), /kdfParams/);
  assert.throws(() => sandbox.MyPlannerE2EERuntime.createRuntime({
    db: {}, storage: {}, workerUrl: "/worker.js", kdfParams: {}
  }), /onUnlocked/);
});

test("lock and dispose revoke both recovery and planner sessions", () => {
  const { sandbox, calls } = fixture();
  const runtime = sandbox.MyPlannerE2EERuntime.createRuntime({
    db: {}, storage: {}, workerUrl: "/worker.js", kdfParams: {},
    onUnlocked() {}
  });
  runtime.lock();
  assert.equal(calls.some(x => x[0] === "recovery-lock"), true);
  assert.equal(calls.some(x => x[0] === "app-lock"), true);
  runtime.dispose();
  const before = calls.length;
  runtime.lock();
  assert.equal(calls.length, before);
});
