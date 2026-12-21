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

test("account entry loads local state before attempting cloud sync", () => {
  const enter = section("async function enter(u)", 'window.addEventListener("online"');
  const localLoad = enter.indexOf("localLoad();");
  const cloudLoad = enter.indexOf("await cloudLoad();");
  assert.ok(localLoad >= 0 && cloudLoad > localLoad);
});

test("cloud load preserves pending local edits and avoids replacing them blindly", () => {
  const cloudLoad = section("async function cloudLoad()", "async function cloudSave()");
  assert.match(cloudLoad, /const pending = hasPendingLocal\(\);/);
  assert.match(cloudLoad, /if \(pending && data\?\.data\?\.tasks\)/);
  assert.match(cloudLoad, /mergePlannerData\(readCloudBase\(\),state,data\.data,conflicts\)/);
  assert.match(cloudLoad, /local data kept/);
  assert.match(cloudLoad, /legacyRecoveryRequired = true/);
});

test("cloud writes use compare-and-set and retry concurrent writers", () => {
  const cloudSave = section("async function cloudSave()", "function save()");
  assert.match(cloudSave, /\.eq\("updated_at",current\.updated_at\)/);
  assert.match(cloudSave, /if\(!result\.data\) continue/);
  assert.match(cloudSave, /another device wrote first/);
  assert.match(cloudSave, /revision!==saveRevision/);
});

test("realtime updates are account-filtered and do not overwrite pending local edits", () => {
  const subscribe = section("function subscribe()", "async function enter(u)");
  assert.match(subscribe, /filter: "user_id=eq\." \+ user\.id/);
  assert.match(subscribe, /if \(hasPendingLocal\(\)\)/);
  assert.match(subscribe, /setCloudVersion\(p\.new\.updated_at\)/);
  assert.ok(subscribe.indexOf("setCloudVersion(p.new.updated_at)") < subscribe.indexOf("local();"));
});
