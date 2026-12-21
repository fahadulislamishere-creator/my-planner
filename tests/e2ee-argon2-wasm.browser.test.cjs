"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const vendorRoot = path.join(root, "vendor", "argon2-browser");

test("vendored Emscripten runtime initializes from embedded WASM without fetching argon2.wasm", { timeout: 30000 }, async () => {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const files = {
      "/argon2-wasm-loader.js": path.join(vendorRoot, "argon2-wasm-loader.js"),
      "/dist/argon2.js": path.join(vendorRoot, "dist", "argon2.js")
    };
    if (pathname === "/") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><meta charset=utf-8><title>Argon2 runtime smoke test</title>");
      return;
    }
    const file = files[pathname];
    if (!file) {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type": pathname.endsWith(".js") ? "text/javascript" : "application/octet-stream"
    });
    fs.createReadStream(file).pipe(response);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch({ headless: true });
  let unexpectedWasmRequests = 0;

  try {
    const page = await browser.newPage();
    page.on("request", (request) => {
      if (/\/argon2\.wasm(?:\?|$)/.test(request.url())) unexpectedWasmRequests += 1;
    });
    await page.goto(origin);
    await page.addScriptTag({ url: `${origin}/argon2-wasm-loader.js` });

    const result = await page.evaluate(async () => {
      const wasmBinary = await window.loadArgon2WasmBinary();
      let initialized = false;
      window.Module = {
        wasmBinary,
        onRuntimeInitialized() {
          initialized = true;
        }
      };
      await window.loadArgon2WasmModule();
      return new Promise((resolve, reject) => {
        const started = Date.now();
        const check = () => {
          if (initialized) {
            resolve({
              initialized,
              wasmBinaryLength: wasmBinary.byteLength,
              hasArgon2Hash: typeof window.Module._argon2_hash === "function"
            });
          } else if (Date.now() - started > 10000) {
            reject(new Error("Emscripten runtime initialization timed out."));
          } else {
            setTimeout(check, 10);
          }
        };
        check();
      });
    });

    assert.equal(result.initialized, true);
    assert.ok(result.wasmBinaryLength > 0);
    assert.equal(result.hasArgon2Hash, true);
    assert.equal(unexpectedWasmRequests, 0, "runtime must not request an external argon2.wasm file");
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
