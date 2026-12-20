"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

test("legacy reading-log rows receive deterministic merge identities", () => {
  assert.match(source, /state\.v8\.readingLog\.forEach\(\(entry,index\)=>\{/);
  assert.match(source, /entry\.id="legacy-reading:"\+\[date,book,pages,index\]\.map\(encodeURIComponent\)\.join\(":"\);/);
  assert.match(source, /if\(!entry\.id\)/);
});

test("new reading-log entries receive unique IDs", () => {
  const appends = source.match(/state\.v8\.readingLog\.push\(\{id:uid\(\),date:today\(\),book:b\.name,pages:delta\}\);/g) || [];
  assert.equal(appends.length, 2, "both manual page updates and quick-add page updates must assign IDs");
});

test("existing tracking reading sessions retain their existing IDs", () => {
  assert.match(source, /const sessionId=crypto\.randomUUID\(\);\s*state\.tracking\.reading\.push\(\{id:sessionId,/);
});
