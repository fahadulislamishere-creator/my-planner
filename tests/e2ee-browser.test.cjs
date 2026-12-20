const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

test("Chromium persists non-extractable account CryptoKeys in IndexedDB", async () => {
  const cryptoSource = fs.readFileSync(path.join(__dirname, "..", "e2ee-crypto.js"), "utf8");
  const server = http.createServer((req, res) => {
    if (req.url === "/e2ee-crypto.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(cryptoSource);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end('<!doctype html><meta charset="utf-8"><script src="/e2ee-crypto.js"></script>');
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const address = server.address();
    const origin = `http://127.0.0.1:${address.port}`;
    await page.goto(origin);

    const first = await page.evaluate(async () => {
      const raw = MyPlannerE2EE.createDataKeyMaterial();
      const key = await MyPlannerE2EE.importDataKey(raw);
      raw.fill(0);
      const sample = { tasks: [{ id: "private", title: "browser persistence test" }] };
      const encrypted = await MyPlannerE2EE.encryptPlannerState(key, "account-a", sample);
      await MyPlannerE2EE.storeDeviceKey("account-a", key);
      return {
        extractable: key.extractable,
        decrypted: await MyPlannerE2EE.decryptPlannerState(key, "account-a", encrypted)
      };
    });
    assert.equal(first.extractable, false);
    assert.equal(first.decrypted.tasks[0].title, "browser persistence test");

    await page.reload();
    const afterReload = await page.evaluate(async () => {
      const restored = await MyPlannerE2EE.loadDeviceKey("account-a");
      const otherAccount = await MyPlannerE2EE.loadDeviceKey("account-b");
      if (restored) await MyPlannerE2EE.removeDeviceKey("account-a");
      const afterDelete = await MyPlannerE2EE.loadDeviceKey("account-a");
      return {
        restored: !!restored,
        extractable: restored?.extractable ?? null,
        algorithm: restored?.algorithm?.name ?? null,
        otherAccount: !!otherAccount,
        afterDelete: !!afterDelete
      };
    });
    assert.deepEqual(afterReload, {
      restored: true,
      extractable: false,
      algorithm: "AES-GCM",
      otherAccount: false,
      afterDelete: false
    });
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
