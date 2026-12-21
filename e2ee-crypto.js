/* My Planner client-side encryption.
 * AES-256-GCM data encryption; PBKDF2-SHA-256 wraps a random data key.
 * The master password and recovery code never leave this browser.
 */
(function (root) {
  "use strict";

  const VERSION = 1;
  const ITERATIONS = 310000;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let activeAccount = null;
  let activeKey = null;
  let activeMeta = null;

  function bytesToBase64(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }
  function base64ToBytes(value) {
    const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
    return Uint8Array.from(binary, c => c.charCodeAt(0));
  }
  function randomBytes(length) {
    return crypto.getRandomValues(new Uint8Array(length));
  }
  function bytesToHex(bytes) {
    return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  }
  function sameMeta(a, b) {
    return !!a && !!b && a.version === b.version && a.algorithm === b.algorithm &&
      a.kdf === b.kdf && a.iterations === b.iterations &&
      a.passwordSalt === b.passwordSalt && a.recoverySalt === b.recoverySalt &&
      a.passwordWrappedKey?.iv === b.passwordWrappedKey?.iv &&
      a.passwordWrappedKey?.value === b.passwordWrappedKey?.value &&
      a.recoveryWrappedKey?.iv === b.recoveryWrappedKey?.iv &&
      a.recoveryWrappedKey?.value === b.recoveryWrappedKey?.value;
  }
  function assertAccount(accountId) {
    if (typeof accountId !== "string" || !accountId.trim()) throw new Error("A valid account is required.");
  }
  function assertPassword(password) {
    if (typeof password !== "string" || password.length < 12) {
      throw new Error("Master Password must contain at least 12 characters.");
    }
  }
  async function deriveWrappingKey(secret, salt) {
    const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }
  async function wrapKey(wrappingKey, rawKey) {
    const iv = randomBytes(12);
    const wrapped = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrappingKey, rawKey);
    return { iv: bytesToBase64(iv), value: bytesToBase64(new Uint8Array(wrapped)) };
  }
  async function unwrapKey(wrappingKey, wrapped) {
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(wrapped.iv) },
      wrappingKey,
      base64ToBytes(wrapped.value)
    );
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }
  function aad(accountId) {
    return encoder.encode("my-planner|encrypted-record|v" + VERSION + "|" + accountId);
  }
  function isEnvelope(value) {
    return !!value && typeof value === "object" && value.__planner_e2ee === VERSION &&
      value.meta && value.payload && value.payload.iv && value.payload.ciphertext;
  }
  function lock() {
    activeAccount = null;
    activeKey = null;
    activeMeta = null;
  }
  async function setup(accountId, password) {
    assertAccount(accountId);
    assertPassword(password);
    const rawDataKey = randomBytes(32);
    const passwordSalt = randomBytes(16);
    const recoverySalt = randomBytes(16);
    const recoveryCode = bytesToHex(randomBytes(24));
    const passwordKey = await deriveWrappingKey(password, passwordSalt);
    const recoveryKey = await deriveWrappingKey(recoveryCode, recoverySalt);
    const meta = {
      version: VERSION,
      algorithm: "AES-256-GCM",
      kdf: "PBKDF2-SHA-256",
      iterations: ITERATIONS,
      passwordSalt: bytesToBase64(passwordSalt),
      passwordWrappedKey: await wrapKey(passwordKey, rawDataKey),
      recoverySalt: bytesToBase64(recoverySalt),
      recoveryWrappedKey: await wrapKey(recoveryKey, rawDataKey)
    };
    activeKey = await crypto.subtle.importKey("raw", rawDataKey, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    activeAccount = accountId;
    activeMeta = meta;
    rawDataKey.fill(0);
    return Object.freeze({ meta, recoveryCode });
  }
  async function unlockWithPassword(accountId, password, meta) {
    assertAccount(accountId);
    assertPassword(password);
    if (!meta || meta.version !== VERSION || meta.algorithm !== "AES-256-GCM") throw new Error("Unsupported encryption metadata.");
    const key = await deriveWrappingKey(password, base64ToBytes(meta.passwordSalt));
    activeKey = await unwrapKey(key, meta.passwordWrappedKey);
    activeAccount = accountId;
    activeMeta = meta;
    return Object.freeze({ unlocked: true, method: "password" });
  }
  async function unlockWithRecovery(accountId, recoveryCode, meta) {
    assertAccount(accountId);
    if (typeof recoveryCode !== "string" || recoveryCode.trim().length < 20) throw new Error("Enter the full Recovery Code.");
    if (!meta || meta.version !== VERSION || meta.algorithm !== "AES-256-GCM") throw new Error("Unsupported encryption metadata.");
    const key = await deriveWrappingKey(recoveryCode.trim().toUpperCase(), base64ToBytes(meta.recoverySalt));
    activeKey = await unwrapKey(key, meta.recoveryWrappedKey);
    activeAccount = accountId;
    activeMeta = meta;
    return Object.freeze({ unlocked: true, method: "recovery" });
  }
  async function encrypt(value) {
    if (!activeKey || !activeAccount || !activeMeta) throw new Error("Planner encryption is locked.");
    const iv = randomBytes(12);
    const plaintext = encoder.encode(JSON.stringify(value));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad(activeAccount) },
      activeKey,
      plaintext
    );
    return {
      __planner_e2ee: VERSION,
      meta: activeMeta,
      payload: { iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) }
    };
  }
  async function decrypt(envelope) {
    if (!isEnvelope(envelope)) return envelope;
    if (!activeKey || !activeAccount || !activeMeta) throw new Error("Unlock the planner before reading encrypted data.");
    if (!sameMeta(envelope.meta, activeMeta)) throw new Error("Encryption metadata changed; unlock again.");
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: base64ToBytes(envelope.payload.iv), additionalData: aad(activeAccount) },
      activeKey,
      base64ToBytes(envelope.payload.ciphertext)
    );
    return JSON.parse(decoder.decode(plaintext));
  }

  root.MyPlannerE2EE = Object.freeze({
    setup, unlockWithPassword, unlockWithRecovery, encrypt, decrypt, isEnvelope, lock,
    snapshot: () => Object.freeze({ unlocked: !!activeKey, accountId: activeAccount })
  });
})(typeof window !== "undefined" ? window : globalThis);
