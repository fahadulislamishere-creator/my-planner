/* My Planner E2EE planner-data adapter.
 * The app must use this adapter for every planner_data/local-cache path.
 * Plaintext legacy records are rejected; migration is a separate explicit flow.
 */
(function (root) {
  "use strict";

  const TABLE = "planner_data";
  const FORMAT = "my-planner-encrypted-planner-data";

  function createPlannerAdapter(options) {
    const deps = options || {};
    const boundary = deps.boundary;
    const storage = deps.storage || root.localStorage;
    const db = deps.db;
    if (!boundary || typeof boundary.sealForLocalCache !== "function" ||
        typeof boundary.openFromLocalCache !== "function" ||
        typeof boundary.sealForCloud !== "function" ||
        typeof boundary.openFromCloud !== "function") {
      throw new Error("An E2EE storage boundary is required.");
    }
    if (!storage || typeof storage.getItem !== "function" ||
        typeof storage.setItem !== "function") {
      throw new Error("Account-scoped local storage is unavailable.");
    }
    if (!db || typeof db.from !== "function") {
      throw new Error("An authenticated Supabase client is required.");
    }

    function assertAccount(id) {
      if (typeof id !== "string" || !id.trim() || id.length > 256) {
        throw new Error("A valid account identity is required.");
      }
    }
    function localKey(id) {
      assertAccount(id);
      return "myplanner:" + encodeURIComponent(id) + ":data";
    }
    function assertEncrypted(record, id) {
      if (!boundary.isEncryptedRecord(record) || record.accountId !== id ||
          record.format !== FORMAT) {
        throw new Error("Legacy plaintext or unsupported planner data found. Explicit migration is required; no data was loaded.");
      }
    }
    function nextTimestamp(previous) {
      return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
    }

    async function loadLocal(accountId) {
      const raw = storage.getItem(localKey(accountId));
      if (raw == null) return null;
      let record;
      try { record = JSON.parse(raw); }
      catch (_) { throw new Error("Local planner cache is invalid; original data was left untouched."); }
      assertEncrypted(record, accountId);
      return boundary.openFromLocalCache(accountId, record);
    }

    async function saveLocal(accountId, state) {
      const record = await boundary.sealForLocalCache(accountId, state);
      const serialized = JSON.stringify(record);
      storage.setItem(localKey(accountId), serialized);
      return Object.freeze({ saved: true, encrypted: true });
    }

    async function readCloudRecord(accountId) {
      assertAccount(accountId);
      const { data, error } = await db.from(TABLE)
        .select("data, updated_at").eq("user_id", accountId).maybeSingle();
      if (error) throw error;
      return data || null;
    }

    async function loadCloud(accountId) {
      const row = await readCloudRecord(accountId);
      if (!row) return Object.freeze({ state: null, updatedAt: null });
      assertEncrypted(row.data, accountId);
      const state = await boundary.openFromCloud(accountId, row.data);
      return Object.freeze({ state, updatedAt: row.updated_at || null });
    }

    async function saveCloud(accountId, state, expectedUpdatedAt) {
      assertAccount(accountId);
      const current = await readCloudRecord(accountId);
      const currentVersion = current ? (current.updated_at || null) : null;
      if (currentVersion !== (expectedUpdatedAt || null)) {
        return Object.freeze({ saved: false, conflict: true, updatedAt: currentVersion });
      }
      if (current) assertEncrypted(current.data, accountId);

      const encrypted = await boundary.sealForCloud(accountId, state);
      const updatedAt = nextTimestamp(currentVersion);
      let result;
      if (current) {
        result = await db.from(TABLE)
          .update({ data: encrypted, updated_at: updatedAt })
          .eq("user_id", accountId).eq("updated_at", current.updated_at)
          .select("data, updated_at").maybeSingle();
      } else {
        result = await db.from(TABLE)
          .insert({ user_id: accountId, data: encrypted, updated_at: updatedAt })
          .select("data, updated_at").maybeSingle();
      }
      if (result.error) {
        if (result.error.code === "23505") {
          return Object.freeze({ saved: false, conflict: true, updatedAt: null });
        }
        throw result.error;
      }
      if (!result.data) {
        return Object.freeze({ saved: false, conflict: true, updatedAt: null });
      }
      assertEncrypted(result.data.data, accountId);
      return Object.freeze({ saved: true, conflict: false, updatedAt: result.data.updated_at });
    }

    async function decodeRealtime(accountId, row) {
      assertAccount(accountId);
      if (!row || !row.data) return null;
      assertEncrypted(row.data, accountId);
      return boundary.openFromCloud(accountId, row.data);
    }

    return Object.freeze({
      loadLocal, saveLocal, loadCloud, saveCloud, decodeRealtime,
      localStorageKey: localKey
    });
  }

  root.MyPlannerE2EEPlannerAdapter = Object.freeze({ createPlannerAdapter });
})(typeof window !== "undefined" ? window : globalThis);
