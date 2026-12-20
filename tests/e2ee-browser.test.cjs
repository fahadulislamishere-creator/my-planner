const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

test("Chromium persists non-extractable account CryptoKeys in IndexedDB", async () => {
  const cryptoSource = fs.readFileSync(path.join(__dirname, "..", "e2ee-crypto.js"), "utf8");
  const server = http.createServer((req, res) => {
    const assets = {
      "/e2ee-crypto.js": cryptoSource,
      "/e2ee-storage-boundary.js": fs.readFileSync(path.join(__dirname, "..", "e2ee-storage-boundary.js"), "utf8"),
      "/e2ee-planner-adapter.js": fs.readFileSync(path.join(__dirname, "..", "e2ee-planner-adapter.js"), "utf8"),
      "/e2ee-argon2id.js": fs.readFileSync(path.join(__dirname, "..", "e2ee-argon2id.js"), "utf8"),
      "/argon2-wasm-loader.js": fs.readFileSync(path.join(__dirname, "..", "vendor/argon2-browser/argon2-wasm-loader.js"), "utf8"),
      "/argon2.js": fs.readFileSync(path.join(__dirname, "..", "vendor/argon2-browser/lib/argon2.js"), "utf8"),
      "/dist/argon2.js": fs.readFileSync(path.join(__dirname, "..", "vendor/argon2-browser/dist/argon2.js"), "utf8")
    };
    if (assets[req.url]) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(assets[req.url]);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end('<!doctype html><meta charset="utf-8"><script src="/argon2-wasm-loader.js"></script><script src="/argon2.js"></script><script src="/e2ee-argon2id.js"></script><script src="/e2ee-crypto.js"></script><script src="/e2ee-storage-boundary.js"></script><script src="/e2ee-planner-adapter.js"></script>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  let browser;
  let context;
  try {
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext();
    const page = await context.newPage();
    const address = server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    await page.goto(origin);

    const kdfVector = await page.evaluate(async () => {
      const result = await argon2.hash({
        pass: "password",
        salt: "somesalt",
        time: 2,
        mem: 65536,
        parallelism: 1,
        hashLen: 32,
        type: argon2.ArgonType.Argon2id
      });
      const adapterSalt = new TextEncoder().encode("sixteen-byte-salt");
      const adapterSaltBefore = Array.from(adapterSalt);
      const adapterResult = await MyPlannerArgon2id.derive(
        "password", adapterSalt,
        { iterations: 2, memorySize: 19456, parallelism: 1, hashLength: 32 }
      );
      return {
        vector: result.hashHex,
        adapterLength: adapterResult.byteLength,
        callerSaltPreserved: adapterSalt.every((value, index) => value === adapterSaltBefore[index])
      };
    });
    assert.equal(kdfVector.vector, "09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7");
    assert.equal(kdfVector.adapterLength, 32);
    assert.equal(kdfVector.callerSaltPreserved, true);

    const first = await page.evaluate(async () => {
      const raw = MyPlannerE2EE.createDataKeyMaterial();
      const keyEnvelope = await MyPlannerE2EE.createPasswordKeyEnvelope(
        "correct password", "account-a", raw, MyPlannerArgon2id.derive,
        { name: "argon2id", version: 19, memorySize: 19456, iterations: 2, parallelism: 1, hashLength: 32 }
      );
      const key = await MyPlannerE2EE.openPasswordKeyEnvelope(
        "correct password", "account-a", keyEnvelope, MyPlannerArgon2id.derive
      );
      const sample = { tasks: [{ id: "private", title: "browser persistence test" }] };
      const encrypted = await MyPlannerE2EE.encryptPlannerState(key, "account-a", sample);
      await MyPlannerE2EE.storeDeviceKey("account-a", key);
      raw.fill(0);
      const wrongPasswordRejected = await MyPlannerE2EE.openPasswordKeyEnvelope(
        "incorrect password", "account-a", keyEnvelope, MyPlannerArgon2id.derive
      ).then(() => false, () => true);
      return {
        extractable: key.extractable,
        wrongPasswordRejected,
        decrypted: await MyPlannerE2EE.decryptPlannerState(key, "account-a", encrypted)
      };
    });
    assert.equal(first.extractable, false);
    assert.equal(first.wrongPasswordRejected, true);
    assert.equal(first.decrypted.tasks[0].title, "browser persistence test");

    await page.reload();
    const afterReload = await page.evaluate(async () => {
      const restored = await MyPlannerE2EE.loadDeviceKey("account-a");
      const otherAccount = await MyPlannerE2EE.loadDeviceKey("account-b");
      return {
        restored: !!restored,
        extractable: restored?.extractable ?? null,
        algorithm: restored?.algorithm?.name ?? null,
        otherAccount: !!otherAccount
      };
    });
    assert.deepEqual(afterReload, {
      restored: true,
      extractable: false,
      algorithm: "AES-GCM",
      otherAccount: false
    });

    // Two tabs in the same browser profile must see the same account-scoped key store.
    const secondTab = await context.newPage();
    await secondTab.goto(origin);
    const tabIsolation = await secondTab.evaluate(async () => {
      const accountA = await MyPlannerE2EE.loadDeviceKey("account-a");
      const accountB = await MyPlannerE2EE.loadDeviceKey("account-b");
      const otherRaw = MyPlannerE2EE.createDataKeyMaterial();
      const otherKey = await MyPlannerE2EE.importDataKey(otherRaw);
      otherRaw.fill(0);
      await MyPlannerE2EE.storeDeviceKey("account-b", otherKey);
      return { accountA: !!accountA, accountB: !!accountB };
    });
    assert.deepEqual(tabIsolation, { accountA: true, accountB: false });

    await secondTab.evaluate(() => MyPlannerE2EE.removeDeviceKey("account-a"));
    const removedAcrossTabs = await page.evaluate(async () => ({
      accountA: !!(await MyPlannerE2EE.loadDeviceKey("account-a")),
      accountB: !!(await MyPlannerE2EE.loadDeviceKey("account-b"))
    }));
    assert.deepEqual(removedAcrossTabs, { accountA: false, accountB: true });
    await secondTab.close();
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});


test("Chromium planner adapter stores real encrypted local data and preserves legacy plaintext", async () => {
  const assets = {
    "/e2ee-crypto.js": fs.readFileSync(path.join(__dirname, "..", "e2ee-crypto.js"), "utf8"),
    "/e2ee-storage-boundary.js": fs.readFileSync(path.join(__dirname, "..", "e2ee-storage-boundary.js"), "utf8"),
    "/e2ee-planner-adapter.js": fs.readFileSync(path.join(__dirname, "..", "e2ee-planner-adapter.js"), "utf8")
  };
  const server = http.createServer((req, res) => {
    if (assets[req.url]) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(assets[req.url]);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end('<!doctype html><meta charset="utf-8"><script src="/e2ee-crypto.js"></script><script src="/e2ee-storage-boundary.js"></script><script src="/e2ee-planner-adapter.js"></script>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  let browser;
  let context;
  try {
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext();
    const page = await context.newPage();
    const address = server.address();
    await page.goto(`http://127.0.0.1:${address.port}`);
    const result = await page.evaluate(async () => {
      const raw = MyPlannerE2EE.createDataKeyMaterial();
      const key = await MyPlannerE2EE.importDataKey(raw);
      raw.fill(0);
      await MyPlannerE2EE.storeDeviceKey("account-a", key);
      const boundary = MyPlannerE2EEStorage.createStorageBoundary({
        crypto: MyPlannerE2EE,
        getKey: async id => MyPlannerE2EE.loadDeviceKey(id)
      });
      const adapter = MyPlannerE2EEPlannerAdapter.createPlannerAdapter({
        boundary, storage: localStorage,
        db: { from() { throw new Error("cloud should not be touched by local-only test"); } }
      });
      const state = { tasks: [{ id: "secret", title: "browser private planner item" }] };
      await adapter.saveLocal("account-a", state);
      const rawStored = localStorage.getItem("myplanner:account-a:data");
      const roundTrip = await adapter.loadLocal("account-a");
      localStorage.setItem("myplanner:account-b:data", rawStored);
      const wrongAccountRejected = await adapter.loadLocal("account-b").then(() => false, () => true);
      const legacy = JSON.stringify({ tasks: [{ title: "legacy must survive" }] });
      localStorage.setItem("myplanner:legacy-account:data", legacy);
      const legacyRejected = await adapter.loadLocal("legacy-account").then(() => false, () => true);
      return {
        ciphertextHidesPlaintext: !rawStored.includes("browser private planner item"),
        roundTripMatches: roundTrip.tasks[0].title === state.tasks[0].title,
        wrongAccountRejected,
        legacyRejected,
        legacyUnchanged: localStorage.getItem("myplanner:legacy-account:data") === legacy
      };
    });
    assert.deepEqual(result, {
      ciphertextHidesPlaintext: true,
      roundTripMatches: true,
      wrongAccountRejected: true,
      legacyRejected: true,
      legacyUnchanged: true
    });
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
