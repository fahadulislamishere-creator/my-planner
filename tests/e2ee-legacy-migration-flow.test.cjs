const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { TextEncoder } = require("node:util");

const sandbox = { Object, Array, JSON, Error, Number, TextEncoder, Buffer };
sandbox.window = sandbox;
for (const file of ["e2ee-backup.js", "e2ee-migration.js", "e2ee-legacy-migration-flow.js"]) {
  vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox);
}

function fixture() {
  const calls = [];
  const crypto = {
    encryptPlannerState: async (key, id, state) => ({
      ciphertext: Buffer.from(JSON.stringify(state)).toString("base64"),
      accountId: id
    }),
    decryptPlannerState: async (key, id, envelope) => {
      assert.equal(envelope.accountId, id);
      return JSON.parse(Buffer.from(envelope.ciphertext, "base64").toString("utf8"));
    }
  };
  const flow = sandbox.MyPlannerE2EELegacyMigration.createLegacyMigrationFlow({
    backup: sandbox.MyPlannerE2EEBackup,
    migration: sandbox.MyPlannerE2EEMigration,
    crypto,
    getKey: async id => ({ accountId: id }),
    writeEncrypted: async (id, envelope, meta) => {
      calls.push({ id, envelope, meta });
      return { saved: true };
    }
  });
  return { flow, calls };
}

function backupText(data) {
  return JSON.stringify({ format: "my-planner-backup", version: 1, data });
}

test("preparation validates backup and verifies encryption without writing destination", async () => {
  const f = fixture();
  const data = { tasks: [{ id: "t1", title: "Keep task" }], tracking: { water: 4 } };
  const result = await f.flow.prepare("user-a", backupText(data), data, { kind: "local", backupId: "backup-a" });
  assert.deepEqual({ ...result }, {
    ready: true, accountId: "user-a", source: "local",
    backupId: "backup-a", encrypted: true, verified: true
  });
  assert.equal(f.calls.length, 0);
  assert.equal(f.flow.snapshot().awaitingConfirmation, true);
});

test("does not write without explicit confirmation or for another account", async () => {
  const f = fixture();
  const data = { tasks: [] };
  await f.flow.prepare("user-a", backupText(data), data, { kind: "cloud", backupId: "backup-a" });
  await assert.rejects(() => f.flow.commit("user-a", false), /Explicit confirmation/);
  await assert.rejects(() => f.flow.commit("user-b", true), /No verified migration/);
  assert.equal(f.calls.length, 0);
});

test("explicit commit writes only the verified encrypted envelope and retains legacy data", async () => {
  const f = fixture();
  const data = { tasks: [{ id: "t1", title: "Original" }] };
  const original = JSON.stringify(data);
  await f.flow.prepare("user-a", backupText(data), data, { kind: "cloud", backupId: "backup-a" });
  const result = await f.flow.commit("user-a", true);
  assert.deepEqual({ ...result }, { saved: true, encrypted: true, legacyDataPreserved: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].id, "user-a");
  assert.equal(typeof f.calls[0].envelope.ciphertext, "string");
  assert.equal(JSON.stringify(f.calls[0]).includes("Original"), false);
  assert.equal(JSON.stringify(data), original);
  assert.equal(f.flow.snapshot().awaitingConfirmation, false);
});

test("failed encrypted destination preserves pending candidate for a safe retry", async () => {
  const data = { tasks: [] };
  const calls = [];
  const crypto = {
    encryptPlannerState: async () => ({ ciphertext: "encrypted" }),
    decryptPlannerState: async () => data
  };
  const flow = sandbox.MyPlannerE2EELegacyMigration.createLegacyMigrationFlow({
    backup: sandbox.MyPlannerE2EEBackup,
    migration: sandbox.MyPlannerE2EEMigration,
    crypto,
    getKey: async () => ({}),
    writeEncrypted: async () => { calls.push("write"); return { saved: false }; }
  });
  await flow.prepare("user-a", backupText(data), data, { kind: "local", backupId: "backup-a" });
  await assert.rejects(() => flow.commit("user-a", true), /did not confirm the save/);
  assert.equal(flow.snapshot().awaitingConfirmation, true);
  assert.deepEqual(calls, ["write"]);
});

test("cancel discards only the in-memory candidate and does not touch legacy data", async () => {
  const f = fixture();
  const data = { tasks: [{ id: "x" }] };
  const original = JSON.stringify(data);
  await f.flow.prepare("user-a", backupText(data), data, { kind: "local", backupId: "backup-a" });
  assert.deepEqual({ ...f.flow.cancel("user-a") }, { cancelled: true, legacyDataPreserved: true });
  assert.equal(f.flow.snapshot().awaitingConfirmation, false);
  assert.equal(f.calls.length, 0);
  assert.equal(JSON.stringify(data), original);
});

test("rejects backup mismatch before creating a pending migration", async () => {
  const f = fixture();
  await assert.rejects(
    () => f.flow.prepare("user-a", backupText({ tasks: [{ id: "wrong" }] }), { tasks: [] }, { kind: "local", backupId: "backup-a" }),
    /matching, validated My Planner backup/
  );
  assert.equal(f.flow.snapshot().awaitingConfirmation, false);
  assert.equal(f.calls.length, 0);
});

test("backup preview exposes only safe metadata and performs no writes", () => {
  const f = fixture();
  const data = { tasks: [{ id: "secret-id", title: "Private task title" }, { id: "2" }] };
  const preview = f.flow.preview("user-a", JSON.stringify({
    format: "my-planner-backup", version: 1, exported_at: "2026-12-21T00:00:00.000Z", data
  }), { kind: "local", backupId: "backup-preview" });
  assert.deepEqual({ ...preview }, {
    valid: true, accountId: "user-a", source: "local", backupId: "backup-preview",
    exportedAt: "2026-12-21T00:00:00.000Z", taskCount: 2,
    encrypted: false, writesPerformed: false
  });
  assert.equal(JSON.stringify(preview).includes("Private task title"), false);
  assert.equal(f.calls.length, 0);
});

test("concurrent commits cannot write the same migration twice", async () => {
  const data = { tasks: [] };
  let release;
  let signalStarted;
  const started = new Promise(resolve => { signalStarted = resolve; });
  let writes = 0;
  const crypto = {
    encryptPlannerState: async () => ({ ciphertext: "encrypted" }),
    decryptPlannerState: async () => data
  };
  const flow = sandbox.MyPlannerE2EELegacyMigration.createLegacyMigrationFlow({
    backup: sandbox.MyPlannerE2EEBackup,
    migration: sandbox.MyPlannerE2EEMigration,
    crypto,
    getKey: async () => ({}),
    writeEncrypted: async () => {
      writes += 1;
      signalStarted();
      await new Promise(resolve => { release = resolve; });
      return { saved: true };
    }
  });
  await flow.prepare("user-a", backupText(data), data, { kind: "local", backupId: "backup-race" });
  const first = flow.commit("user-a", true);
  await started;
  await assert.rejects(() => flow.commit("user-a", true), /already in progress/);
  assert.equal(writes, 1);
  release();
  const result = await first;
  assert.equal(result.saved, true);
  assert.equal(writes, 1);
});
