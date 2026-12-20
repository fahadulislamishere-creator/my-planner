"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

function section(start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `missing source anchor: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing end anchor: ${end}`);
  return source.slice(from, to);
}

test("private local-storage keys are namespaced by the authenticated user ID", () => {
  const start = source.indexOf("function accountStorageKey(key)");
  assert.ok(start >= 0, "accountStorageKey must exist");
  const end = source.indexOf("\n    }", start);
  assert.ok(end > start, "accountStorageKey must have a complete function body");
  const declaration = source.slice(start, end + 6);
  const sandbox = { user: { id: "account-a" }, encodeURIComponent, Error };
  const keyFor = vm.runInNewContext(`(${declaration})`, sandbox);
  assert.equal(keyFor("data"), "myplanner:account-a:data");
  sandbox.user = { id: "account-b" };
  assert.equal(keyFor("data"), "myplanner:account-b:data");
  assert.notEqual(keyFor("data"), "myplanner:account-a:data");
});

test("private storage helpers always pass through the account namespace", () => {
  assert.ok(source.includes("function accountGet(key) { try { return localStorage.getItem(accountStorageKey(key));"));
  assert.ok(source.includes("function accountSet(key, value) { localStorage.setItem(accountStorageKey(key), value);"));
  assert.ok(source.includes("function accountRemove(key) { localStorage.removeItem(accountStorageKey(key));"));
});

test("switching accounts clears in-memory state before loading the new account cache", () => {
  const enter = section("async function enter(u)", 'window.addEventListener("online"');
  const reset = enter.indexOf("state = emptyPlannerState();");
  const assignUser = enter.indexOf("user = u;");
  const load = enter.indexOf("localLoad();");
  assert.ok(reset >= 0 && reset < assignUser, "old account state must be cleared before assigning the new user");
  assert.ok(load > assignUser, "new account cache must load only after the new user is active");
});

test("sign-out invalidates in-flight work and clears the visible account state", () => {
  const auth = section("db.auth.onAuthStateChange", '$("#authform").onsubmit');
  assert.ok(auth.includes("accountGeneration++;"));
  assert.ok(auth.includes("user = null;"));
  assert.ok(auth.includes("state = emptyPlannerState();"));
  assert.ok(auth.indexOf("state = emptyPlannerState();") < auth.indexOf('$("#app").classList.add("hide")'));
});
