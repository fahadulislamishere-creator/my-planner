const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { TextEncoder } = require("node:util");

const sandbox = { Object, Array, JSON, Error, Number, TextEncoder };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-backup.js", "utf8"), sandbox);
const backup = sandbox.MyPlannerE2EEBackup;

test("accepts a valid legacy backup without modifying its planner snapshot", () => {
  const data = { tasks: [{ id: "t1", title: "Keep me" }], tracking: { days: {} } };
  const original = JSON.stringify(data);
  const parsed = backup.parseBackupText(JSON.stringify({
    format: "my-planner-backup", version: 1, exported_at: "2026-12-21T00:00:00.000Z", data
  }));
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.data)), data);
  assert.equal(JSON.stringify(data), original);
  assert.equal(parsed.exportedAt, "2026-12-21T00:00:00.000Z");
});

test("rejects malformed, unsupported, and structurally invalid backups", () => {
  assert.throws(() => backup.parseBackupText(""), /non-empty/);
  assert.throws(() => backup.parseBackupText("{"), /valid JSON/);
  assert.throws(() => backup.parseBackupText(JSON.stringify({ format: "other", version: 1, data: { tasks: [] } })), /Unsupported/);
  assert.throws(() => backup.parseBackupText(JSON.stringify({ format: "my-planner-backup", version: 2, data: { tasks: [] } })), /Unsupported/);
  assert.throws(() => backup.parseBackupText(JSON.stringify({ format: "my-planner-backup", version: 1, data: [] })), /tasks array/);
  assert.throws(() => backup.parseBackupText(JSON.stringify({ format: "my-planner-backup", version: 1, data: { tasks: {} } })), /tasks array/);
});

test("rejects oversized backup input before parsing", () => {
  const input = JSON.stringify({ format: "my-planner-backup", version: 1, data: { tasks: [] } });
  assert.throws(() => backup.parseBackupText(input, 8), /too large/);
});

test("freezes the imported planner snapshot recursively to prevent post-validation tampering", () => {
  const parsed = backup.parseBackupText(JSON.stringify({
    format: "my-planner-backup", version: 1,
    data: { tasks: [{ id: "t1", title: "Original" }], tracking: { water: { count: 4 } } }
  }));
  assert.equal(Object.isFrozen(parsed.data), true);
  assert.equal(Object.isFrozen(parsed.data.tasks), true);
  assert.equal(Object.isFrozen(parsed.data.tasks[0]), true);
  assert.equal(Object.isFrozen(parsed.data.tracking.water), true);
});

test("rejects prototype-sensitive keys before exposing backup data", () => {
  const text = '{"format":"my-planner-backup","version":1,"data":{"tasks":[],"__proto__":{"polluted":true}}}';
  assert.throws(() => backup.parseBackupText(text), /unsafe object key/);
});

test("rejects excessively deep planner data safely", () => {
  let nested = {};
  let cursor = nested;
  for (let i = 0; i < 102; i += 1) {
    cursor.child = {};
    cursor = cursor.child;
  }
  assert.throws(() => backup.parseBackupText(JSON.stringify({
    format: "my-planner-backup", version: 1, data: { tasks: [], nested }
  })), /nested too deeply/);
});
