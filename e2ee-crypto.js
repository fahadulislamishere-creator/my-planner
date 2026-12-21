/* My Planner E2EE primitives — versioned, WebCrypto-only envelope.
 * Password KDF is deliberately injected: production must provide a pinned,
 * locally bundled Argon2id implementation. Never substitute a weak fallback.
 */
(function (root) {
  "use strict";

  const VERSION = 1;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const subtle = () => {
    if (!root.crypto || !root.crypto.subtle) throw new Error("WebCrypto is unavailable in this browser.");
    return root.crypto.subtle;
  };
  const bytesToB64 = bytes => {
    let binary = "";
    new Uint8Array(bytes).forEach(byte => { binary += String.fromCharCode(byte); });
    return btoa(binary);
  };
  const b64ToBytes = value => {
    if (typeof value !== "string" || !value.length || value.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
      throw new Error("Invalid base64 encoding.");
    }
    const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
    if (bytesToB64(bytes) !== value) throw new Error("Non-canonical base64 encoding.");
    return bytes;
  };
  const randomBytes = length => {
    if (!root.crypto || typeof root.crypto.getRandomValues !== "function") {
      throw new Error("Secure random number generation is unavailable.");
    }
    return root.crypto.getRandomValues(new Uint8Array(length));
  };
  const aad = (kind, userId) => {
    if (typeof userId !== "string" || !userId.trim() || userId.length > 256) {
      throw new Error("A valid account identity is required for encryption.");
    }
    return encoder.encode("my-planner:e2ee:v" + VERSION + ":" + kind + ":" + userId);
  };

  function createDataKeyMaterial() {
    return randomBytes(32);
  }

  async function importDataKey(raw) {
    if (!(raw instanceof Uint8Array) || raw.byteLength !== 32) throw new Error("Invalid data key material.");
    return subtle().importKey("raw", raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  async function encryptBytes(key, bytes, additionalData) {
    const iv = randomBytes(12);
    const encrypted = await subtle().encrypt(
      { name: "AES-GCM", iv, additionalData, tagLength: 128 }, key, bytes
    );
    return { iv: bytesToB64(iv), ciphertext: bytesToB64(encrypted) };
  }

  async function decryptBytes(key, record, additionalData) {
    if (!record || typeof record.iv !== "string" || typeof record.ciphertext !== "string") {
      throw new Error("Invalid encrypted record.");
    }
    const iv = b64ToBytes(record.iv);
    const ciphertext = b64ToBytes(record.ciphertext);
    if (iv.byteLength !== 12 || ciphertext.byteLength < 16) {
      throw new Error("Invalid AES-GCM nonce or ciphertext length.");
    }
    return new Uint8Array(await subtle().decrypt(
      { name: "AES-GCM", iv, additionalData, tagLength: 128 }, key, ciphertext
    ));
  }

  async function encryptPlannerState(dataKey, userId, state) {
    const additionalData = aad("planner", userId);
    if (!state || !Array.isArray(state.tasks)) throw new Error("Invalid planner state.");
    const payload = encoder.encode(JSON.stringify(state));
    try {
      const sealed = await encryptBytes(dataKey, payload, additionalData);
      return { format: "my-planner-e2ee", version: VERSION, ...sealed };
    } finally {
      payload.fill(0);
    }
  }

  async function decryptPlannerState(dataKey, userId, envelope) {
    if (!envelope || envelope.format !== "my-planner-e2ee" || envelope.version !== VERSION) {
      throw new Error("Unsupported encrypted planner format.");
    }
    const plain = await decryptBytes(dataKey, envelope, aad("planner", userId));
    try {
      const state = JSON.parse(decoder.decode(plain));
      if (!state || !Array.isArray(state.tasks)) throw new Error("Decrypted planner data is invalid.");
      return state;
    } finally {
      plain.fill(0);
    }
  }

  async function wrapDataKey(wrappingKey, userId, rawDataKey) {
    if (!(rawDataKey instanceof Uint8Array) || rawDataKey.byteLength !== 32) throw new Error("Invalid data key material.");
    const wrapped = await encryptBytes(wrappingKey, rawDataKey, aad("dek", userId));
    return { format: "my-planner-key-envelope", version: VERSION, ...wrapped };
  }

  async function unwrapDataKey(wrappingKey, userId, envelope) {
    if (!envelope || envelope.format !== "my-planner-key-envelope" || envelope.version !== VERSION) {
      throw new Error("Unsupported key envelope.");
    }
    const raw = await decryptBytes(wrappingKey, envelope, aad("dek", userId));
    try {
      if (raw.byteLength !== 32) throw new Error("Invalid data key length.");
      return await importDataKey(raw);
    } finally {
      raw.fill(0);
    }
  }

  // KDF settings are carried in the envelope and bounded before running Argon2id.
  // Final security parameters must be selected after real-device benchmarking.
  function validateKdfParams(params) {
    if (!params || params.name !== "argon2id" || params.version !== 19 ||
        !Number.isInteger(params.memorySize) || params.memorySize < 19456 || params.memorySize > 65536 ||
        !Number.isInteger(params.iterations) || params.iterations < 2 || params.iterations > 10 ||
        !Number.isInteger(params.parallelism) || params.parallelism < 1 || params.parallelism > 4 ||
        params.memorySize < 8 * params.parallelism || params.hashLength !== 32) {
      throw new Error("Invalid or unsupported Argon2id parameters.");
    }
  }

  // The caller must supply the audited, locally bundled Argon2id adapter.
  // No PBKDF2 downgrade or implicit work-factor defaults.
  async function derivePasswordWrappingKey(password, salt, argon2id, params, signal) {
    if (typeof password !== "string" || !password.length) throw new Error("Password is required.");
    if (typeof argon2id !== "function") throw new Error("A locally bundled Argon2id provider is required.");
    if (!(salt instanceof Uint8Array) || salt.byteLength < 16 || salt.byteLength > 64) {
      throw new Error("Invalid Argon2id salt.");
    }
    validateKdfParams(params);
    const raw = await argon2id(password, salt, {
      iterations: params.iterations,
      parallelism: params.parallelism,
      memorySize: params.memorySize,
      hashLength: params.hashLength
    }, signal);
    if (!(raw instanceof Uint8Array)) throw new Error("Argon2id provider returned an invalid key.");
    try {
      if (raw.byteLength !== 32) throw new Error("Argon2id provider returned an invalid key.");
      return await subtle().importKey("raw", raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    } finally {
      raw.fill(0);
    }
  }

  async function createPasswordKeyEnvelope(password, userId, rawDataKey, argon2id, params, signal) {
    // Validate account binding before expensive password KDF work.
    aad("dek", userId);
    validateKdfParams(params);
    const salt = randomBytes(16);
    const wrappingKey = await derivePasswordWrappingKey(password, salt, argon2id, params, signal);
    const wrapped = await wrapDataKey(wrappingKey, userId, rawDataKey);
    return {
      ...wrapped,
      kdf: {
        name: "argon2id",
        version: 19,
        salt: bytesToB64(salt),
        memorySize: params.memorySize,
        iterations: params.iterations,
        parallelism: params.parallelism,
        hashLength: 32
      }
    };
  }

  async function openPasswordKeyEnvelope(password, userId, envelope, argon2id, signal) {
    // Reject invalid account context before running the expensive password KDF.
    aad("dek", userId);
    if (!envelope || envelope.format !== "my-planner-key-envelope" || envelope.version !== VERSION ||
        !envelope.kdf || envelope.kdf.name !== "argon2id" || envelope.kdf.version !== 19) {
      throw new Error("Unsupported password key envelope.");
    }
    const params = {
      name: envelope.kdf.name,
      version: envelope.kdf.version,
      memorySize: envelope.kdf.memorySize,
      iterations: envelope.kdf.iterations,
      parallelism: envelope.kdf.parallelism,
      hashLength: envelope.kdf.hashLength
    };
    validateKdfParams(params);
    const salt = b64ToBytes(envelope.kdf.salt);
    if (salt.byteLength !== 16) throw new Error("Invalid password key salt length.");
    const wrappingKey = await derivePasswordWrappingKey(password, salt, argon2id, params, signal);
    return unwrapDataKey(wrappingKey, userId, envelope);
  }


  // A pending recovery key is temporarily wrapped by the login-password KDF key.
  // It uses distinct AAD and a distinct envelope format from the DEK envelope.
  async function createPendingRecoveryKeyEnvelope(password, userId, rawRecoveryKey, argon2id, params) {
    aad("pending-recovery-key", userId);
    if (!(rawRecoveryKey instanceof Uint8Array) || rawRecoveryKey.byteLength !== 32) {
      throw new Error("Invalid recovery key material.");
    }
    validateKdfParams(params);
    const salt = randomBytes(16);
    const wrappingKey = await derivePasswordWrappingKey(password, salt, argon2id, params);
    const sealed = await encryptBytes(wrappingKey, rawRecoveryKey, aad("pending-recovery-key", userId));
    return {
      format: "my-planner-pending-recovery-key-envelope", version: VERSION, ...sealed,
      kdf: { name: "argon2id", version: 19, salt: bytesToB64(salt),
        memorySize: params.memorySize, iterations: params.iterations,
        parallelism: params.parallelism, hashLength: 32 }
    };
  }

  async function openPendingRecoveryKeyEnvelope(password, userId, envelope, argon2id) {
    aad("pending-recovery-key", userId);
    if (!envelope || envelope.format !== "my-planner-pending-recovery-key-envelope" ||
        envelope.version !== VERSION || !envelope.kdf || envelope.kdf.name !== "argon2id" ||
        envelope.kdf.version !== 19) {
      throw new Error("Unsupported pending recovery key envelope.");
    }
    const params = { name: envelope.kdf.name, version: envelope.kdf.version,
      memorySize: envelope.kdf.memorySize, iterations: envelope.kdf.iterations,
      parallelism: envelope.kdf.parallelism, hashLength: envelope.kdf.hashLength };
    validateKdfParams(params);
    const salt = b64ToBytes(envelope.kdf.salt);
    if (salt.byteLength !== 16) throw new Error("Invalid pending recovery key salt length.");
    const wrappingKey = await derivePasswordWrappingKey(password, salt, argon2id, params);
    const raw = await decryptBytes(wrappingKey, envelope, aad("pending-recovery-key", userId));
    if (raw.byteLength !== 32) {
      raw.fill(0);
      throw new Error("Invalid pending recovery key length.");
    }
    return raw; // Caller must zeroize after reconstructing the recovery code.
  }

  // Recovery keys are independent random secrets, not derived from the login password.
  // The printable code is a canonical Base64 encoding of 256 bits of entropy.
  function createRecoveryKeyMaterial() {
    return randomBytes(32);
  }

  function exportRecoveryKeyCode(rawRecoveryKey) {
    if (!(rawRecoveryKey instanceof Uint8Array) || rawRecoveryKey.byteLength !== 32) {
      throw new Error("Invalid recovery key material.");
    }
    return bytesToB64(rawRecoveryKey);
  }

  function importRecoveryKeyCode(code) {
    const raw = b64ToBytes(code);
    if (raw.byteLength !== 32) {
      raw.fill(0);
      throw new Error("Invalid recovery key code length.");
    }
    return raw;
  }

  async function createRecoveryKeyEnvelope(userId, rawDataKey, rawRecoveryKey) {
    aad("recovery-dek", userId);
    if (!(rawDataKey instanceof Uint8Array) || rawDataKey.byteLength !== 32 ||
        !(rawRecoveryKey instanceof Uint8Array) || rawRecoveryKey.byteLength !== 32) {
      throw new Error("Invalid data or recovery key material.");
    }
    const recoveryWrappingKey = await importDataKey(rawRecoveryKey);
    const sealed = await encryptBytes(recoveryWrappingKey, rawDataKey, aad("recovery-dek", userId));
    return { format: "my-planner-recovery-key-envelope", version: VERSION, ...sealed };
  }

  async function openRecoveryKeyEnvelope(userId, rawRecoveryKey, envelope) {
    const additionalData = aad("recovery-dek", userId);
    if (!envelope || envelope.format !== "my-planner-recovery-key-envelope" || envelope.version !== VERSION) {
      throw new Error("Unsupported recovery key envelope.");
    }
    if (!(rawRecoveryKey instanceof Uint8Array) || rawRecoveryKey.byteLength !== 32) {
      throw new Error("Invalid recovery key material.");
    }
    const recoveryWrappingKey = await importDataKey(rawRecoveryKey);
    const rawDataKey = await decryptBytes(recoveryWrappingKey, envelope, additionalData);
    try {
      if (rawDataKey.byteLength !== 32) throw new Error("Invalid recovered data key length.");
      return await importDataKey(rawDataKey);
    } finally {
      rawDataKey.fill(0);
    }
  }

  function assertUserId(userId) {
    if (typeof userId !== "string" || !userId.trim() || userId.length > 256) {
      throw new Error("A valid account identity is required for device key storage.");
    }
  }

  function openKeyStore() {
    return new Promise((resolve, reject) => {
      if (!root.indexedDB) return reject(new Error("Secure key storage is unavailable."));
      const request = root.indexedDB.open("my-planner-e2ee", 1);
      let settled = false;
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("keys")) request.result.createObjectStore("keys");
      };
      request.onsuccess = () => {
        // A blocked open may later succeed after another tab closes its connection.
        // Close that late connection instead of leaking it after the caller has failed.
        if (settled) return request.result.close();
        settled = true;
        resolve(request.result);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        reject(request.error || new Error("Could not open key storage."));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        reject(new Error("Key storage upgrade is blocked by another tab."));
      };
    });
  }

  function isValidDeviceKey(key) {
    return !!key && key.type === "secret" && !key.extractable &&
      key.algorithm && key.algorithm.name === "AES-GCM" && key.algorithm.length === 256 &&
      Array.isArray(key.usages) && key.usages.includes("encrypt") && key.usages.includes("decrypt");
  }

  async function storeDeviceKey(userId, key) {
    assertUserId(userId);
    if (!isValidDeviceKey(key)) throw new Error("Only a valid non-extractable AES-256-GCM account key can be stored.");
    const db = await openKeyStore();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("keys", "readwrite");
        tx.objectStore("keys").put(key, userId);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error("Could not store device key."));
        tx.onabort = () => reject(tx.error || new Error("Device key storage aborted."));
      });
    } finally { db.close(); }
  }

  async function loadDeviceKey(userId) {
    assertUserId(userId);
    const db = await openKeyStore();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("keys", "readonly");
        const request = tx.objectStore("keys").get(userId);
        request.onsuccess = () => {
          const key = request.result || null;
          if (key && !isValidDeviceKey(key)) {
            reject(new Error("Stored device key failed validation."));
          } else resolve(key);
        };
        request.onerror = () => reject(request.error || new Error("Could not read device key."));
      });
    } finally { db.close(); }
  }

  async function removeDeviceKey(userId) {
    assertUserId(userId);
    const db = await openKeyStore();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction("keys", "readwrite");
        tx.objectStore("keys").delete(userId);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error("Could not remove device key."));
      });
    } finally { db.close(); }
  }

  root.MyPlannerE2EE = Object.freeze({
    version: VERSION, createDataKeyMaterial, importDataKey, encryptPlannerState, decryptPlannerState,
    wrapDataKey, unwrapDataKey, derivePasswordWrappingKey, createPasswordKeyEnvelope, openPasswordKeyEnvelope,
    createPendingRecoveryKeyEnvelope, openPendingRecoveryKeyEnvelope,
    createRecoveryKeyMaterial, exportRecoveryKeyCode, importRecoveryKeyCode, createRecoveryKeyEnvelope, openRecoveryKeyEnvelope,
    storeDeviceKey, loadDeviceKey, removeDeviceKey
  });
})(typeof window !== "undefined" ? window : globalThis);
