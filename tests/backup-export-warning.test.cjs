const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("plaintext planner backup requires explicit warning confirmation before export", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const start = source.indexOf("function exportPlannerBackup()");
  assert.notEqual(start, -1, "backup export function must exist");

  const nextFunction = source.indexOf("\n    function ", start + 1);
  const body = source.slice(start, nextFunction === -1 ? undefined : nextFunction);
  const warning = 'This backup will contain readable (unencrypted) planner data.';
  const confirmation = body.indexOf("if (!confirm(");
  const payloadCreation = body.indexOf("const payload = {");
  const downloadCreation = body.indexOf("URL.createObjectURL");

  assert.notEqual(body.indexOf(warning), -1, "warning must explain that backup data is plaintext");
  assert.notEqual(confirmation, -1, "export must require an explicit confirmation");
  assert.ok(payloadCreation > confirmation, "confirmation must happen before backup serialization");
  assert.ok(downloadCreation > confirmation, "confirmation must happen before creating a downloadable file");
  assert.match(body.slice(confirmation, payloadCreation), /return;/, "cancel must exit without exporting");
});
