const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

test("real Chromium recovery flow verifies planner data before enabling sync", async () => {
  const root = path.join(__dirname, "..");
  const files = {
    "/e2ee-crypto.js": "e2ee-crypto.js",
    "/e2ee-argon2id.js": "e2ee-argon2id.js",
    "/e2ee-recovery-flow.js": "e2ee-recovery-flow.js",
    "/e2ee-storage-boundary.js": "e2ee-storage-boundary.js",
    "/argon2-wasm-loader.js": "vendor/argon2-browser/argon2-wasm-loader.js",
    "/argon2.js": "vendor/argon2-browser/lib/argon2.js",
    "/dist/argon2.js": "vendor/argon2-browser/dist/argon2.js"
  };
  const assets = Object.fromEntries(Object.entries(files).map(([url, file]) =>
    [url, fs.readFileSync(path.join(root, file), "utf8")]));
  const server = http.createServer((req, res) => {
    if (assets[req.url]) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(assets[req.url]);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end('<!doctype html><meta charset="utf-8"><script src="/argon2-wasm-loader.js"></script><script src="/argon2.js"></script><script src="/e2ee-argon2id.js"></script><script src="/e2ee-crypto.js"></script><script src="/e2ee-recovery-flow.js"></script><script src="/e2ee-storage-boundary.js"></script>');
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
    await page.goto("http://127.0.0.1:" + address.port);

    const setup = await page.evaluate(async () => {
      const C = MyPlannerE2EE;
      const params = { name: "argon2id", version: 19, memorySize: 19456, iterations: 2, parallelism: 1, hashLength: 32 };
      const serverEnvelopes = new Map();
      let plannerEnvelope;
      let testOnlyRecoveryCode;
      const adapters = {
        readEnvelopes: async id => serverEnvelopes.get(id) || null,
        hasDeviceKey: async id => !!(await C.loadDeviceKey(id)),
        createSetup: async (id, password) => {
          const rawDataKey = C.createDataKeyMaterial();
          const rawRecoveryKey = C.createRecoveryKeyMaterial();
          try {
            const deviceKey = await C.importDataKey(rawDataKey);
            const passwordEnvelope = await C.createPasswordKeyEnvelope(password, id, rawDataKey, MyPlannerArgon2id.derive, params);
            const recoveryEnvelope = await C.createRecoveryKeyEnvelope(id, rawDataKey, rawRecoveryKey);
            const pendingRecoveryKeyEnvelope = await C.createPendingRecoveryKeyEnvelope(password, id, rawRecoveryKey, MyPlannerArgon2id.derive, params);
            const recoveryCode = C.exportRecoveryKeyCode(rawRecoveryKey);
            testOnlyRecoveryCode = recoveryCode;
            plannerEnvelope = await C.encryptPlannerState(deviceKey, id, { tasks: [{ id: "private-task", title: "recovery verified" }] });
            return { deviceKey, passwordEnvelope, recoveryEnvelope, pendingRecoveryKeyEnvelope, recoveryCode };
          } finally { rawDataKey.fill(0); rawRecoveryKey.fill(0); }
        },
        storeDeviceKey: C.storeDeviceKey,
        loadDeviceKey: C.loadDeviceKey,
        openPendingRecoveryCode: async (id, password, envelope) => {
          const raw = await C.openPendingRecoveryKeyEnvelope(password, id, envelope, MyPlannerArgon2id.derive);
          try { return C.exportRecoveryKeyCode(raw); }
          finally { raw.fill(0); }
        },
        confirmSetup: async (id, expectedEnvelope) => {
          const row = serverEnvelopes.get(id);
          if (!row || JSON.stringify(row.pendingRecoveryKeyEnvelope) !== JSON.stringify(expectedEnvelope) || row.setupStatus !== "pending") throw new Error("stale setup");
          serverEnvelopes.set(id, { ...row, setupStatus: "confirmed", pendingRecoveryKeyEnvelope: null });
        },
        saveEnvelopes: async (id, row) => serverEnvelopes.set(id, row),
        verifyPlannerData: async (id, key) => {
          const state = await C.decryptPlannerState(key, id, plannerEnvelope);
          if (state.tasks[0]?.title !== "recovery verified") throw new Error("Planner data verification failed");
        },
        recoverWithCode: async (id, code, envelope) => {
          const raw = C.importRecoveryKeyCode(code);
          try { return await C.openRecoveryKeyEnvelope(id, raw, envelope); }
          finally { raw.fill(0); }
        }
      };
      const flow = MyPlannerE2EERecoveryFlow.createRecoveryFlow(adapters);
      const first = await flow.startSetup("browser-account", "test password");
      const challenge = flow.getConfirmationChallenge();
      // Test-only adapter capture; production UI must show the code only through explicit reveal.
      const answer = challenge.map(index => testOnlyRecoveryCode[index]).join("");
      const confirmed = await flow.confirmRecoverySaved(answer);
      return { status: first.status, canSyncBeforeConfirmation: first.canSync, challenge,
        confirmedStatus: confirmed.status, canSyncAfterConfirmation: confirmed.canSync,
        codeCleared: !confirmed.recoveryCodeVisible };
    });
    assert.equal(setup.status, "awaiting-recovery-confirmation");
    assert.equal(setup.canSyncBeforeConfirmation, false);
    assert.equal(setup.challenge.length, 2);
    assert.equal(setup.confirmedStatus, "ready");
    assert.equal(setup.canSyncAfterConfirmation, true);
    assert.equal(setup.codeCleared, true);

    // Exercise recovery against a real IndexedDB CryptoKey and AES-GCM envelope.
    const recovered = await page.evaluate(async () => {
      const C = MyPlannerE2EE;
      const rawDataKey = C.createDataKeyMaterial();
      const rawRecoveryKey = C.createRecoveryKeyMaterial();
      try {
        const key = await C.importDataKey(rawDataKey);
        const recoveryEnvelope = await C.createRecoveryKeyEnvelope("recovery-account", rawDataKey, rawRecoveryKey);
        const recoveryCode = C.exportRecoveryKeyCode(rawRecoveryKey);
        const plannerEnvelope = await C.encryptPlannerState(key, "recovery-account", { tasks: [{ id: "t1", title: "verified after recovery" }] });
        const row = { recoveryEnvelope };
        const stored = new Map([["recovery-account", row]]);
        const flow = MyPlannerE2EERecoveryFlow.createRecoveryFlow({
          readEnvelopes: async id => stored.get(id) || null,
          hasDeviceKey: async id => !!(await C.loadDeviceKey(id)),
          createSetup: async () => { throw new Error("must not initialize during recovery"); },
          storeDeviceKey: C.storeDeviceKey,
          saveEnvelopes: async () => { throw new Error("must not write during recovery"); },
          verifyPlannerData: async (id, recoveredKey) => {
            const state = await C.decryptPlannerState(recoveredKey, id, plannerEnvelope);
            if (state.tasks[0].title !== "verified after recovery") throw new Error("bad planner payload");
          },
          recoverWithCode: async (id, code, envelope) => {
            const raw = C.importRecoveryKeyCode(code);
            try { return await C.openRecoveryKeyEnvelope(id, raw, envelope); }
            finally { raw.fill(0); }
          }
        });
        const wrong = await flow.recover("recovery-account", "not-a-valid-code");
        const wrongKeyWasNotStored = !(await C.loadDeviceKey("recovery-account"));
        const good = await flow.recover("recovery-account", recoveryCode);
        const restored = await C.loadDeviceKey("recovery-account");
        return { wrongStatus: wrong.status, wrongKeyWasNotStored, goodStatus: good.status,
          canSync: good.canSync, restored: !!restored, extractable: restored?.extractable ?? null };
      } finally { rawDataKey.fill(0); rawRecoveryKey.fill(0); }
    });
    assert.equal(recovered.wrongStatus, "locked");
    assert.equal(recovered.wrongKeyWasNotStored, true);
    assert.equal(recovered.goodStatus, "ready");
    assert.equal(recovered.canSync, true);
    assert.equal(recovered.restored, true);
    assert.equal(recovered.extractable, false);

    const storageBoundary = await page.evaluate(async () => {
      const C = MyPlannerE2EE;
      const raw = C.createDataKeyMaterial();
      try {
        const key = await C.importDataKey(raw);
        await C.storeDeviceKey("storage-account", key);
      } finally { raw.fill(0); }
      const boundary = MyPlannerE2EEStorage.createStorageBoundary({
        crypto: C,
        getKey: C.loadDeviceKey
      });
      const state = { tasks: [{ id: "private", title: "encrypted boundary check" }] };
      const cloudRecord = await boundary.sealForCloud("storage-account", state);
      const localRecord = await boundary.sealForLocalCache("storage-account", state);
      return {
        cloudTagged: boundary.isEncryptedRecord(cloudRecord),
        localTagged: boundary.isEncryptedRecord(localRecord),
        plaintextAbsent: !JSON.stringify(cloudRecord).includes("encrypted boundary check") &&
          !JSON.stringify(localRecord).includes("encrypted boundary check"),
        cloudRoundTrip: (await boundary.openFromCloud("storage-account", cloudRecord)).tasks[0].title,
        localRoundTrip: (await boundary.openFromLocalCache("storage-account", localRecord)).tasks[0].title
      };
    });
    assert.equal(storageBoundary.cloudTagged, true);
    assert.equal(storageBoundary.localTagged, true);
    assert.equal(storageBoundary.plaintextAbsent, true);
    assert.equal(storageBoundary.cloudRoundTrip, "encrypted boundary check");
    assert.equal(storageBoundary.localRoundTrip, "encrypted boundary check");

    // Simulate a reload after the device key was stored but before server envelopes were saved.
    // A fresh controller has no in-memory pending material and must fail closed.
    const interrupted = await page.evaluate(async () => {
      const C = MyPlannerE2EE;
      const id = "interrupted-setup-account";
      const raw = C.createDataKeyMaterial();
      try {
        const key = await C.importDataKey(raw);
        await C.storeDeviceKey(id, key);
      } finally { raw.fill(0); }
      let setupCalls = 0;
      let writes = 0;
      const flow = MyPlannerE2EERecoveryFlow.createRecoveryFlow({
        readEnvelopes: async () => null,
        hasDeviceKey: async accountId => !!(await C.loadDeviceKey(accountId)),
        createSetup: async () => { setupCalls += 1; throw new Error("must not create a replacement key"); },
        storeDeviceKey: C.storeDeviceKey,
        saveEnvelopes: async () => { writes += 1; },
        verifyPlannerData: async () => {},
        recoverWithCode: async () => { throw new Error("not used"); }
      });
      const inspected = await flow.inspect(id);
      const attempted = await flow.startSetup(id, "password after reload");
      return { inspected: inspected.status, attempted: attempted.status,
        setupCalls, writes, canSync: attempted.canSync };
    });
    assert.equal(interrupted.inspected, "orphaned-device-key");
    assert.equal(interrupted.attempted, "orphaned-device-key");
    assert.equal(interrupted.setupCalls, 0);
    assert.equal(interrupted.writes, 0);
    assert.equal(interrupted.canSync, false);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
