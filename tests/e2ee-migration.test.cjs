const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, JSON, Array };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-migration.js", "utf8"), sandbox);

function fixture() {
  let locked = false;
  const calls = [];
  const crypto = {
    encryptPlannerState: async (key, id, state) => {
      calls.push("encrypt");
      return { ciphertext: Buffer.from(JSON.stringify(state)).toString("base64") };
    },
    decryptPlannerState: async (key, id, envelope) => {
      calls.push("decrypt");
      return JSON.parse(Buffer.from(envelope.ciphertext, "base64").toString("utf8"));
    }
  };
  return {
    calls,
    planner: sandbox.MyPlannerE2EEMigration.createMigrationPlanner({
      crypto,
      getKey: async () => locked ? null : { type: "secret" }
    }),
    lock() { locked = true; }
  };
}

test("prepares and verifies encrypted candidate while preserving legacy snapshot", async () => {
  const f = fixture();
  const legacy = { tasks: [{ id: "1", title: "Keep this task" }], tracking: { water: 6 } };
  const original = JSON.stringify(legacy);
  const backupPayload = { format: "my-planner-backup", version: 1, data: legacy };
  const candidate = await f.planner.prepare("account-a", legacy, { kind: "cloud", backupId: "backup-2026-01", backupPayload });
  assert.equal(candidate.verified, true);
  assert.equal(candidate.source.backupId, "backup-2026-01");
  assert.equal(JSON.stringify(candidate).includes("Keep this task"), false);
  const verified = await f.planner.verifyCandidate("account-a", candidate, "backup-2026-01");
  assert.equal(verified.verified, true);
  assert.deepEqual(verified.snapshot, legacy);
  assert.equal(JSON.stringify(legacy), original, "source snapshot must remain unchanged");
});

test("requires a backup reference and rejects wrong account or backup", async () => {
  const f = fixture();
  const state = { tasks: [] };
  await assert.rejects(() => f.planner.prepare("account-a", state, { kind: "local" }), /backup/);
  await assert.rejects(() => f.planner.prepare("account-a", state, { kind: "local", backupId: "backup-a", backupPayload: { format: "my-planner-backup", version: 1, data: { tasks: [{ id: "tampered" }] } } }), /matching, validated My Planner backup/);
  const candidate = await f.planner.prepare("account-a", state, { kind: "local", backupId: "backup-a", backupPayload: { format: "my-planner-backup", version: 1, data: state } });
  await assert.rejects(() => f.planner.verifyCandidate("account-b", candidate, "backup-a"), /invalid/);
  await assert.rejects(() => f.planner.verifyCandidate("account-a", candidate, "backup-b"), /invalid/);
});

test("locked account cannot prepare or verify migration candidate", async () => {
  const f = fixture();
  f.lock();
  await assert.rejects(() => f.planner.prepare("account-a", { tasks: [] }, { kind: "local", backupId: "backup-a", backupPayload: { format: "my-planner-backup", version: 1, data: { tasks: [] } } }), /locked/);
  const candidate = { format: "my-planner-e2ee-migration-candidate", version: 1, accountId: "account-a", verified: true, source: { kind: "local", backupId: "backup-a" }, envelope: {} };
  await assert.rejects(() => f.planner.verifyCandidate("account-a", candidate, "backup-a"), /locked/);
  assert.deepEqual(f.calls, []);
});

test("invalid source and legacy payload fail before encryption", async () => {
  const f = fixture();
  await assert.rejects(() => f.planner.prepare("account-a", [], { kind: "local", backupId: "backup-a" }), /snapshot/);
  await assert.rejects(() => f.planner.prepare("account-a", { tasks: [] }, { kind: "remote", backupId: "backup-a", backupPayload: { format: "my-planner-backup", version: 1, data: { tasks: [] } } }), /backup/);
  assert.deepEqual(f.calls, []);
});
