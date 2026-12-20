"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

function section(start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing source anchor: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing end anchor: ${end}`);
  return source.slice(from, to);
}

test("account-scoped local state is rendered before the cloud request", () => {
  const enter = section("async function enter(u)", 'window.addEventListener("online"');
  const localLoad = enter.indexOf("localLoad();");
  const render = enter.indexOf("render();", localLoad);
  const cloudLoad = enter.indexOf("await cloudLoad();", render);

  assert.ok(localLoad >= 0, "enter() must load the account-scoped local cache");
  assert.ok(render > localLoad, "enter() must render immediately after local load");
  assert.ok(cloudLoad > render, "cloud sync must start after the local render");
});

test("cloud load preserves edits made while its request is in flight", () => {
  const cloudLoad = section("async function cloudLoad()", "async function cloudSave()");
  assert.match(cloudLoad, /const revisionAtStart = saveRevision;/);
  assert.match(cloudLoad, /const pendingAtStart = hasPendingLocal\(\);/);
  assert.match(
    cloudLoad,
    /const pending = pendingAtStart \|\| hasPendingLocal\(\) \|\| saveRevision !== revisionAtStart;/
  );
  assert.ok(
    cloudLoad.indexOf("const pending = pendingAtStart") < cloudLoad.indexOf("if (pending && data?.data?.tasks)"),
    "the in-flight edit check must run before deciding whether to replace or merge cloud state"
  );
});

test("realtime updates advance the three-way merge baseline", () => {
  const subscribe = section("function subscribe()", "async function enter(u)");
  const update = subscribe.indexOf("state = p.new.data;");
  const baseline = subscribe.indexOf("setCloudBase(p.new.data);", update);
  const persist = subscribe.indexOf("local();", update);

  assert.ok(update >= 0, "realtime UPDATE must apply the incoming state");
  assert.ok(baseline > update, "realtime UPDATE must advance the merge baseline");
  assert.ok(persist > baseline, "the baseline must be advanced before local persistence");
});

test("sync remains isolated by account generation during cloud requests", () => {
  const cloudLoad = section("async function cloudLoad()", "async function cloudSave()");
  const cloudSave = section("async function cloudSave()", "function save()");
  assert.match(cloudLoad, /accountGeneration !== generation/);
  assert.match(cloudSave, /accountGeneration !== generation/);
  assert.match(source, /function accountStorageKey\(key\)/);
});
