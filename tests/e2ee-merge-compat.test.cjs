const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function loadProductionMerge() {
  const html = fs.readFileSync("index.html", "utf8");
  const start = html.indexOf("    function sameData(a, b)");
  const end = html.indexOf("    function render()", start);
  assert.notEqual(start, -1, "production sameData helper must exist");
  assert.notEqual(end, -1, "production merge helper must end before render");
  const sandbox = { Object, Array, JSON, Map, Set };
  vm.runInNewContext(html.slice(start, end) + "\nglobalThis.__merge = mergePlannerData;", sandbox);
  return sandbox.__merge;
}

const merge = loadProductionMerge();

test("production three-way merge preserves independent local and cloud edits", () => {
  const base = { tasks: [{ id: "t1", title: "old" }], tracking: { water: 1 } };
  const local = { tasks: [{ id: "t1", title: "local title" }], tracking: { water: 1 } };
  const cloud = { tasks: [{ id: "t1", title: "old" }], tracking: { water: 2 } };
  const conflicts = { count: 0 };
  const result = merge(base, local, cloud, conflicts);
  assert.equal(result.tasks[0].title, "local title");
  assert.equal(result.tracking.water, 2);
  assert.equal(conflicts.count, 0);
});

test("production three-way merge prefers this device on overlapping field edits", () => {
  const base = { tasks: [{ id: "t1", title: "old" }] };
  const local = { tasks: [{ id: "t1", title: "local" }] };
  const cloud = { tasks: [{ id: "t1", title: "remote" }] };
  const conflicts = { count: 0 };
  const result = merge(base, local, cloud, conflicts);
  assert.equal(result.tasks[0].title, "local");
  assert.equal(conflicts.count, 1);
});

test("production three-way merge preserves a remote edit when local deletes the unchanged base item", () => {
  const base = [{ id: "t1", title: "old" }, { id: "t2", title: "keep" }];
  const local = [{ id: "t2", title: "keep" }];
  const cloud = [{ id: "t1", title: "remote edit" }, { id: "t2", title: "keep" }];
  const conflicts = { count: 0 };
  const result = merge(base, local, cloud, conflicts);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [{ id: "t1", title: "remote edit" }, { id: "t2", title: "keep" }]);
  assert.equal(conflicts.count, 0);
});

test("production three-way merge does not mutate either device snapshot", () => {
  const base = { tasks: [{ id: "t1", title: "base" }] };
  const local = { tasks: [{ id: "t1", title: "local" }] };
  const cloud = { tasks: [{ id: "t1", title: "cloud" }] };
  const before = [JSON.stringify(base), JSON.stringify(local), JSON.stringify(cloud)];
  merge(base, local, cloud, { count: 0 });
  assert.deepEqual([JSON.stringify(base), JSON.stringify(local), JSON.stringify(cloud)], before);
});
