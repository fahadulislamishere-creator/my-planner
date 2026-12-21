const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Date, JSON, encodeURIComponent };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-planner-adapter.js", "utf8"), sandbox);

function makeHarness() {
  const local = new Map();
  const ciphertext = new Map();
  const rows = new Map();
  let nonce = 0;
  const boundary = {
    isEncryptedRecord(r) {
      return !!r && r.format === "my-planner-encrypted-planner-data" &&
        r.version === 1 && typeof r.accountId === "string" && !!r.envelope;
    },
    async sealForLocalCache(id, state) { return seal(id, state); },
    async sealForCloud(id, state) { return seal(id, state); },
    async openFromLocalCache(id, record) { return open(id, record); },
    async openFromCloud(id, record) { return open(id, record); }
  };
  function seal(id, state) {
    const token = "opaque-" + (++nonce);
    ciphertext.set(token, structuredClone(state));
    return { format: "my-planner-encrypted-planner-data", version: 1,
      accountId: id, envelope: { ciphertext: token } };
  }
  function open(id, record) {
    if (record.accountId !== id) throw new Error("account binding mismatch");
    const state = ciphertext.get(record.envelope.ciphertext);
    if (!state) throw new Error("unknown ciphertext");
    return structuredClone(state);
  }
  const db = {
    from(table) {
      assert.equal(table, "planner_data");
      let op = "select", payload, userId, expectedVersion;
      const q = {
        select() { return q; },
        eq(key, value) {
          if (key === "user_id") userId = value;
          if (key === "updated_at") expectedVersion = value;
          return q;
        },
        maybeSingle() {
          const current = rows.get(userId || (op === "insert" && payload && payload.user_id)) || null;
          if (op === "select") return Promise.resolve({ data: current, error: null });
          if (op === "insert") {
            if (current) return Promise.resolve({ data: null, error: { code: "23505" } });
            rows.set(payload.user_id, payload);
            return Promise.resolve({ data: payload, error: null });
          }
          if (op === "update") {
            if (!current || current.updated_at !== expectedVersion) {
              return Promise.resolve({ data: null, error: null });
            }
            const next = { ...current, ...payload };
            rows.set(userId, next);
            return Promise.resolve({ data: next, error: null });
          }
        },
        insert(value) { op = "insert"; payload = value; return q; },
        update(value) { op = "update"; payload = value; return q; }
      };
      return q;
    }
  };
  return {
    adapter: sandbox.MyPlannerE2EEPlannerAdapter.createPlannerAdapter({
      boundary, storage: {
        getItem: key => local.has(key) ? local.get(key) : null,
        setItem: (key, value) => local.set(key, value)
      }, db
    }),
    local, rows
  };
}

test("two users have independent local and cloud planner records", async () => {
  const h = makeHarness();
  const a = { tasks: [{ id: "a1", title: "A private task" }] };
  const b = { tasks: [{ id: "b1", title: "B private task" }] };
  await h.adapter.saveLocal("user-a", a);
  await h.adapter.saveLocal("user-b", b);
  const cloudA = await h.adapter.saveCloud("user-a", a, null);
  const cloudB = await h.adapter.saveCloud("user-b", b, null);
  assert.equal(cloudA.saved, true);
  assert.equal(cloudB.saved, true);
  assert.deepEqual(await h.adapter.loadLocal("user-a"), a);
  assert.deepEqual(await h.adapter.loadLocal("user-b"), b);
  assert.deepEqual((await h.adapter.loadCloud("user-a")).state, a);
  assert.deepEqual((await h.adapter.loadCloud("user-b")).state, b);
  assert.notEqual(h.rows.get("user-a").data.accountId, h.rows.get("user-b").data.accountId);
});

test("wrong-account local ciphertext is rejected and neither cache is changed", async () => {
  const h = makeHarness();
  await h.adapter.saveLocal("user-a", { tasks: [{ title: "belongs to A" }] });
  const original = h.local.get("myplanner:user-a:data");
  h.local.set("myplanner:user-b:data", original);
  await assert.rejects(() => h.adapter.loadLocal("user-b"), /Explicit migration is required/);
  assert.equal(h.local.get("myplanner:user-a:data"), original);
  assert.equal(h.local.get("myplanner:user-b:data"), original);
});

test("wrong-account cloud ciphertext is rejected without leaking the other account state", async () => {
  const h = makeHarness();
  const stateA = { tasks: [{ title: "A secret" }] };
  await h.adapter.saveCloud("user-a", stateA, null);
  const rowA = h.rows.get("user-a");
  h.rows.set("user-b", { ...rowA, user_id: "user-b" });
  await assert.rejects(() => h.adapter.loadCloud("user-b"), /Explicit migration is required/);
  await assert.rejects(() => h.adapter.decodeRealtime("user-b", rowA), /Explicit migration is required/);
});

test("malformed local cache and plaintext cloud data fail closed without overwrite", async () => {
  const h = makeHarness();
  h.local.set("myplanner:user-a:data", "{broken json");
  await assert.rejects(() => h.adapter.loadLocal("user-a"), /Local planner cache is invalid/);
  assert.equal(h.local.get("myplanner:user-a:data"), "{broken json");
  h.rows.set("user-a", { user_id: "user-a", data: { tasks: [{ title: "legacy" }] }, updated_at: "2026-01-01T00:00:00.000Z" });
  const before = structuredClone(h.rows.get("user-a"));
  await assert.rejects(() => h.adapter.loadCloud("user-a"), /Explicit migration is required/);
  await assert.rejects(() => h.adapter.saveCloud("user-a", { tasks: [] }, before.updated_at), /Explicit migration is required/);
  assert.deepEqual(h.rows.get("user-a"), before);
});

test("stale cloud version cannot overwrite a newer encrypted record", async () => {
  const h = makeHarness();
  const initial = await h.adapter.saveCloud("user-a", { tasks: [{ title: "initial" }] }, null);
  assert.equal(initial.saved, true);
  const first = await h.adapter.saveCloud("user-a", { tasks: [{ title: "first writer" }] }, initial.updatedAt);
  assert.equal(first.saved, true);
  const stale = await h.adapter.saveCloud("user-a", { tasks: [{ title: "stale writer" }] }, initial.updatedAt);
  assert.deepEqual({ saved: stale.saved, conflict: stale.conflict }, { saved: false, conflict: true });
  assert.equal((await h.adapter.loadCloud("user-a")).state.tasks[0].title, "first writer");
});

test("realtime decode accepts the owning account and rejects other accounts", async () => {
  const h = makeHarness();
  const state = { tasks: [{ id: "rt-1", title: "live update" }] };
  await h.adapter.saveCloud("user-a", state, null);
  const row = h.rows.get("user-a");
  assert.deepEqual(await h.adapter.decodeRealtime("user-a", row), state);
  await assert.rejects(() => h.adapter.decodeRealtime("user-b", row), /Explicit migration is required/);
});

test("concurrent first cloud writes cannot overwrite each other", async () => {
  const h = makeHarness();
  const [left, right] = await Promise.all([
    h.adapter.saveCloud("user-race", { tasks: [{ title: "left writer" }] }, null),
    h.adapter.saveCloud("user-race", { tasks: [{ title: "right writer" }] }, null)
  ]);
  assert.equal([left, right].filter(result => result.saved).length, 1);
  assert.equal([left, right].filter(result => result.conflict).length, 1);
  const stored = await h.adapter.loadCloud("user-race");
  assert.ok(["left writer", "right writer"].includes(stored.state.tasks[0].title));
});

test("malformed and wrong-account realtime payloads fail closed", async () => {
  const h = makeHarness();
  await h.adapter.saveCloud("user-rt", { tasks: [{ title: "valid" }] }, null);
  const row = h.rows.get("user-rt");
  await assert.rejects(
    () => h.adapter.decodeRealtime("user-rt", { ...row, data: { tasks: [] } }),
    /Explicit migration is required/
  );
  await assert.rejects(
    () => h.adapter.decodeRealtime("other-user", row),
    /Explicit migration is required/
  );
  assert.deepEqual((await h.adapter.loadCloud("user-rt")).state, { tasks: [{ title: "valid" }] });
});
