"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

test("vendored Argon2 loader decodes a valid embedded WebAssembly module", async () => {
  const sandbox = {
    URL,
    Uint8Array,
    Promise,
    Error,
    atob,
    document: {
      currentScript: {
        src: "https://planner.invalid/vendor/argon2-browser/argon2-wasm-loader.js"
      }
    }
  };
  sandbox.window = sandbox;
  vm.runInNewContext(
    fs.readFileSync("vendor/argon2-browser/argon2-wasm-loader.js", "utf8"),
    sandbox,
    { filename: "argon2-wasm-loader.js" }
  );

  assert.equal(typeof sandbox.loadArgon2WasmBinary, "function");
  assert.equal(typeof sandbox.loadArgon2WasmModule, "function");

  const bytes = await sandbox.loadArgon2WasmBinary();
  assert.equal(bytes instanceof Uint8Array, true);
  assert.deepEqual([...bytes.slice(0, 4)], [0, 97, 115, 109]);
  assert.equal(WebAssembly.validate(bytes), true);
});

test("vendored Argon2 loader resolves its runtime beside itself, not from a CDN", () => {
  const source = fs.readFileSync("vendor/argon2-browser/argon2-wasm-loader.js", "utf8");
  assert.match(source, /new URL\("dist\/argon2\.js", baseUrl\)/);
  assert.doesNotMatch(source, /https?:\/\/[^\s"]+\.wasm/i);
});

test("embedded bytes are not mistaken for automatic Emscripten injection", () => {
  const loader = fs.readFileSync("vendor/argon2-browser/argon2-wasm-loader.js", "utf8");
  const runtime = fs.readFileSync("vendor/argon2-browser/dist/argon2.js", "utf8");

  assert.match(loader, /does not inject those bytes into Emscripten automatically/i);
  assert.match(runtime, /Module\["wasmBinary"\]/);
  assert.doesNotMatch(loader, /root\.Module\s*\.\s*wasmBinary\s*=/);
});
