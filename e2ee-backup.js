/* Strict reader for legacy My Planner backup files used during explicit E2EE migration. */
(function (root) {
  "use strict";

  const FORMAT = "my-planner-backup";
  const VERSION = 1;
  const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;

  function deepFreeze(value) {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
    Object.keys(value).forEach(key => deepFreeze(value[key]));
    return Object.freeze(value);
  }

  function validateSnapshot(data) {
    if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.tasks)) {
      throw new Error("Backup planner data is invalid; expected a planner object with a tasks array.");
    }
    const stack = [{ value: data, depth: 0 }];
    let visited = 0;
    while (stack.length) {
      const current = stack.pop();
      visited += 1;
      if (visited > 500000) throw new Error("Backup contains too many data entries to import safely.");
      if (current.depth > 100) throw new Error("Backup data is nested too deeply to import safely.");
      if (!current.value || typeof current.value !== "object") continue;
      for (const key of Object.keys(current.value)) {
        if (key === "__proto__" || key === "prototype" || key === "constructor") {
          throw new Error("Backup contains an unsafe object key and cannot be imported.");
        }
        stack.push({ value: current.value[key], depth: current.depth + 1 });
      }
    }
    return data;
  }

  function parseBackupText(text, maxBytes) {
    if (typeof text !== "string" || !text.trim()) throw new Error("Choose a non-empty My Planner backup file.");
    const limit = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_MAX_BYTES;
    if (new TextEncoder().encode(text).byteLength > limit) {
      throw new Error("Backup file is too large to import safely.");
    }
    let payload;
    try { payload = JSON.parse(text); }
    catch (_) { throw new Error("Backup file is not valid JSON."); }
    if (!payload || payload.format !== FORMAT || payload.version !== VERSION) {
      throw new Error("Unsupported backup format or version.");
    }
    validateSnapshot(payload.data);
    deepFreeze(payload.data);
    return Object.freeze({
      format: FORMAT,
      version: VERSION,
      exportedAt: typeof payload.exported_at === "string" ? payload.exported_at : null,
      data: payload.data
    });
  }

  root.MyPlannerE2EEBackup = Object.freeze({
    parseBackupText,
    validateSnapshot,
    format: FORMAT,
    version: VERSION,
    defaultMaxBytes: DEFAULT_MAX_BYTES
  });
})(typeof window !== "undefined" ? window : globalThis);
