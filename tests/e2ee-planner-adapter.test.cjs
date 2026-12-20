const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const sandbox = { Object, Error, Date, JSON, encodeURIComponent };
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync("e2ee-planner-adapter.js", "utf8"), sandbox);

function fixture() {
  const records = new Map();
  const storage = {
    getItem(key) { return records.has(key) ? records.get(key) : null; },
    setItem(key, value) { records.set(key, value); }
  };
  const sealed = new Map();
  let serial = 0;
  const boundary = {
    isEncryptedRecord(value) {
      return !!value && value.format === "my-planner-encrypted-planner-data" &&
        value.version === 1 && typeof value.accountId === "string" && !!value.envelope;
    },
    async sealForLocalCache(id, state) { return seal(id, state); },
    async openFromLocalCache(id, record) { return open(id, record); },
    async sealForCloud(id, state) { return seal(id, state); },
    async openFromCloud(id, record) { return open(id, record); }
  };
  function seal(id, state) {
    const cipher = "opaque-" + (++serial);
    sealed.set(cipher, JSON.parse(JSON.stringify(state)));
    return Promise.resolve({ format: "my-planner-encrypted-planner-data", version: 1,
      accountId: id, envelope: { ciphertext: cipher } });
  }
  function open(id, record) {
    if (record.accountId !== id) throw new Error("wrong account");
    const value = sealed.get(record.envelope.ciphertext);
    if (!value) throw new Error("unknown ciphertext");
    return Promise.resolve(JSON.parse(JSON.stringify(value)));
  }
  let cloudRow = null;
  const db = {
    from(table) {
      assert.equal(table, "planner_data");
      let operation = "select", payload = null, account = null, version = null;
      const query = {
        select() { return query; },
        eq(column, value) {
          if (column === "user_id") account = value;
          if (column === "updated_at") version = value;
          return query;
        },
        maybeSingle() {
          if (operation === "select") return Promise.resolve({ data: cloudRow && cloudRow.user_id === account ? cloudRow : null, error: null });
          if (operation === "update") {
            if (!cloudRow || cloudRow.user_id !== account || cloudRow.updated_at !== version) return Promise.resolve({ data: null, error: null });
            cloudRow = { ...cloudRow, ...payload };
            return Promise.resolve({ data: cloudRow, error: null });
          }
          if (operation === "insert") {
            if (cloudRow) return Promise.resolve({ data: null, error: { code: "23505" } });
            cloudRow = payload;
            return Promise.resolve({ data: cloudRow, error: null });
          }
        },
        update(value) { operation = "update"; payload = value; return query; },
        insert(value) { operation = "insert"; payload = value; return query; }
      };
      return query;
    }
  };
  return {
    adapter: sandbox.MyPlannerE2EEPlannerAdapter.createPlannerAdapter({ boundary, storage, db }),
    storage, records, getCloud: () => cloudRow
  };
}

test("local cache writes and reads only account-bound encrypted records", async () => {
  const f = fixture();
  const state = { tasks: [{ title: "private task" }] };
  await f.adapter.saveLocal("acct-a", state);
  const raw = f.records.get("myplanner:acct-a:data");
  assert.equal(raw.includes("private task"), false);
  assert.deepEqual(await f.adapter.loadLocal("acct-a"), state);
  assert.equal(await f.adapter.loadLocal("acct-b"), null);
  f.records.set("myplanner:acct-b:data", raw);
  await assert.rejects(() => f.adapter.loadLocal("acct-b"), /Explicit migration is required/);
});

test("legacy plaintext local cache is rejected without overwriting it", async () => {
  const f = fixture();
  const key = "myplanner:acct-a:data";
  const legacy = JSON.stringify({ tasks: [{ title: "keep me" }] });
  f.records.set(key, legacy);
  await assert.rejects(() => f.adapter.loadLocal("acct-a"), /Explicit migration is required/);
  assert.equal(f.records.get(key), legacy);
});

test("cloud insert, encrypted read and compare-and-set update work", async () => {
  const f = fixture();
  const first = { tasks: [{ title: "one" }] };
  const inserted = await f.adapter.saveCloud("acct-a", first, null);
  assert.equal(inserted.saved, true);
  assert.equal(JSON.stringify(f.getCloud().data).includes("one"), false);
  const loaded = await f.adapter.loadCloud("acct-a");
  assert.deepEqual(loaded.state, first);
  const second = { tasks: [{ title: "two" }] };
  const updated = await f.adapter.saveCloud("acct-a", second, loaded.updatedAt);
  assert.equal(updated.saved, true);
  assert.deepEqual((await f.adapter.loadCloud("acct-a")).state, second);
  const stale = await f.adapter.saveCloud("acct-a", first, loaded.updatedAt);
  assert.equal(stale.saved, false);
  assert.equal(stale.conflict, true);
});

test("plaintext cloud rows and realtime payloads fail closed", async () => {
  const f = fixture();
  await f.adapter.saveCloud("acct-a", { tasks: [] }, null);
  const row = f.getCloud();
  row.data = { tasks: [{ title: "legacy" }] };
  await assert.rejects(() => f.adapter.loadCloud("acct-a"), /Explicit migration is required/);
  await assert.rejects(() => f.adapter.decodeRealtime("acct-a", row), /Explicit migration is required/);
});
