"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");
const hashwasm = require("hash-wasm");

const root = path.resolve(__dirname, "..");
const vendor = path.join(root, "vendor", "argon2-browser");
const params = { iterations: 2, memorySize: 19456, parallelism: 1, hashLength: 32 };
const password = "my-planner-browser-known-answer";
const salt = new Uint8Array(16).map((_, index) => index + 1);

test("Argon2id Worker matches hash-wasm known output and keeps KDF off the UI thread", { timeout: 30000 }, async (t) => {
  const expected = await hashwasm.argon2id({
    password, salt, iterations: params.iterations, memorySize: params.memorySize,
    parallelism: params.parallelism, hashLength: params.hashLength, outputType: "hex"
  });
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const files = {
      "/vendor/argon2-browser/argon2-wasm-loader.js": path.join(vendor, "argon2-wasm-loader.js"),
      "/vendor/argon2-browser/argon2-worker.js": path.join(vendor, "argon2-worker.js"),
      "/vendor/argon2-browser/lib/argon2.js": path.join(vendor, "lib", "argon2.js"),
      "/vendor/argon2-browser/dist/argon2.js": path.join(vendor, "dist", "argon2.js"),
      "/e2ee-argon2-worker-provider.js": path.join(root, "e2ee-argon2-worker-provider.js")
    };
    if (pathname === "/") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><meta charset=utf-8><title>Argon2 Worker test</title>");
      return;
    }
    const file = files[pathname];
    if (!file) { response.writeHead(404); response.end("not found"); return; }
    response.writeHead(200, { "content-type": pathname.endsWith(".js") ? "text/javascript" : "application/octet-stream" });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  let unexpectedWasmRequests = 0;
  try {
    const page = await browser.newPage();
    page.on("request", request => {
      if (/\/argon2\.wasm(?:\?|$)/.test(request.url())) unexpectedWasmRequests += 1;
    });
    await page.goto(origin);
    await page.addScriptTag({ url: `${origin}/e2ee-argon2-worker-provider.js` });
    const result = await page.evaluate(async ({ password, saltValues, params, workerUrl }) => {
      const derive = window.MyPlannerArgon2WorkerProvider.createWorkerProvider(workerUrl);
      const started = performance.now();
      const output = await derive(password, new Uint8Array(saltValues), params);
      return { hex: [...output].map(value => value.toString(16).padStart(2, "0")).join(""), elapsedMs: performance.now() - started };
    }, { password, saltValues: [...salt], params, workerUrl: `${origin}/vendor/argon2-browser/argon2-worker.js` });
    assert.equal(result.hex, expected);
    assert.ok(result.elapsedMs > 0);
    t.diagnostic(`Chromium desktop KDF smoke: ${result.elapsedMs.toFixed(1)} ms at 19 MiB / 2 iterations / 1 lane (not a mobile qualification).`);
    assert.equal(unexpectedWasmRequests, 0);
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test("aborting a Worker-backed Argon2id derivation terminates the dedicated worker", { timeout: 15000 }, async () => {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const files = {
      "/e2ee-argon2-worker-provider.js": path.join(root, "e2ee-argon2-worker-provider.js"),
      "/vendor/argon2-browser/argon2-worker.js": path.join(vendor, "argon2-worker.js"),
      "/vendor/argon2-browser/argon2-wasm-loader.js": path.join(vendor, "argon2-wasm-loader.js"),
      "/vendor/argon2-browser/lib/argon2.js": path.join(vendor, "lib", "argon2.js"),
      "/vendor/argon2-browser/dist/argon2.js": path.join(vendor, "dist", "argon2.js")
    };
    if (pathname === "/") {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><meta charset=utf-8>");
      return;
    }
    const file = files[pathname];
    if (!file) { response.writeHead(404); response.end("not found"); return; }
    response.writeHead(200, { "content-type": "text/javascript" });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(origin);
    await page.addScriptTag({ url: `${origin}/e2ee-argon2-worker-provider.js` });
    const result = await page.evaluate(async workerUrl => {
      const derive = window.MyPlannerArgon2WorkerProvider.createWorkerProvider(workerUrl);
      const controller = new AbortController();
      const pending = derive("cancellation-test-password", new Uint8Array(16).fill(4), {
        iterations: 10, memorySize: 65536, parallelism: 1, hashLength: 32
      }, controller.signal);
      controller.abort();
      try { await pending; return "unexpected-success"; }
      catch (error) { return error.name; }
    }, `${origin}/vendor/argon2-browser/argon2-worker.js`);
    assert.equal(result, "AbortError");
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
