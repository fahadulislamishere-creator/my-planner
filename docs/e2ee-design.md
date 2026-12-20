# My Planner End-to-End Encryption Design

Status: crypto foundation and Chromium persistence test are under development on `security/e2ee-phase2`. The app's login, local cache, cloud sync, and realtime paths are still plaintext; no encryption is enabled and no production data has been changed.

## Goals

- The same account password is used for sign-in and to unlock planner data.
- A new device can unlock data with the same email and password; no QR pairing is required.
- After a successful unlock, the current device may remember the unlock key locally so the user is not asked every time.
- Supabase stores ciphertext for planner content, not readable planner JSON.
- Existing planner features, offline use, sync conflict handling, and per-user RLS remain intact.

## Proposed cryptographic envelope

- Generate a random 256-bit Data Encryption Key (DEK) for each account.
- Encrypt the serialized planner state with AES-256-GCM using a fresh 96-bit nonce for every encryption.
- Derive a wrapping key from the login password with Argon2id and a random per-account salt. Parameters must be benchmarked on low-end Android/iOS devices before they are fixed.
- Wrap the DEK with AES-GCM; store only the KDF parameters, salt, nonce, and wrapped DEK alongside the encrypted payload. The versioned password-key envelope now records Argon2id v=19, a random 16-byte salt, memory, iteration, parallelism, and 32-byte output settings. The client validates those values before running the KDF.
- Bind envelope version and account identity as authenticated additional data where supported by the chosen format.
- Never store the raw login password or an extractable plaintext DEK in localStorage.

## Local key persistence

Use IndexedDB to persist a non-extractable WebCrypto CryptoKey where browser support permits. Verify structured-clone persistence on supported Safari/iOS, Chrome/Android, Firefox, and desktop browsers. If persistence fails, ask for the password again rather than silently weakening key storage. Clearing site data or signing out may require another unlock.

## Data flow requirements

- Decrypt cloud payloads before three-way merge; encrypt the merged snapshot before cloud writes.
- Decrypt realtime payloads before applying them to application state.
- Encrypt local planner cache and merge baseline; keep only non-sensitive sync metadata outside ciphertext.
- Keep notifications local; review notification content separately because OS notifications may display decrypted task titles.
- Make backup behavior explicit: offer an encrypted backup or clearly warn when exporting plaintext JSON.
- Do not log passwords, keys, decrypted planner objects, or ciphertext-derived secrets.

## Legacy migration and recovery

- Existing rows are plaintext. Do not auto-convert or overwrite them until a verified backup exists and a migration flow can decrypt, encrypt, upload, read back, and verify the result.
- Use a versioned envelope and a compatibility gate to prevent older clients from overwriting encrypted rows with plaintext.
- Password reset by the identity provider cannot recover an E2EE key. A recovery key or already-unlocked trusted device is required to retain access after losing the password. This must be clearly explained before enabling encryption.
- Password changes must unwrap the existing DEK with the old password and re-wrap it using the new password; they must not re-encrypt all planner data.

## Implementation stages

1. Vendor and pin an audited Argon2id implementation locally; verify provenance and file integrity. Avoid runtime CDN loading for password/key code.
2. Implement and test crypto primitives, bounded Argon2id password-key envelope metadata, and serialization independently of app state. Current Node tests use a deterministic test-only KDF stub. A separate real-browser test now exercises the vendored Argon2id WASM implementation against a known-answer vector and IndexedDB CryptoKey persistence.
3. Evaluate the locally vendored `argon2-browser` 1.18.0 candidate (upstream commit `d73916b8efad2ef47140a52acd48b166a4ba97bf`, MIT) with a real Argon2id known-answer vector in Chromium. This candidate is old and has not received an independent security audit; passing a known-answer test proves algorithm wiring, not production security approval. Before enabling it for users, review maintenance/security status and benchmark on low-end devices. Replace it if the review finds a better-maintained audited option.
4. Add password capture to sign-in/sign-up and unlock or initialize the account DEK.
5. Add IndexedDB key persistence with safe fallback behavior. A real Chromium persistence test now covers reload, non-extractability, account isolation, and shared IndexedDB behavior across two tabs. Safari/iOS and Firefox still require device/browser testing.
6. Encrypt/decrypt cloud load, save, and realtime paths, then local cache and merge baseline. Do not start this until the real KDF is bundled and unlock flow is tested.
7. Add legacy migration, recovery-key flow, encrypted backup, and clear UX.
8. Run regression tests for account isolation, offline mode, conflict merges, backup/restore, password changes, and supported browsers.
9. Only after review and explicit approval, plan production migration and deployment.

## Security boundary

E2EE protects stored planner content from a database or server operator who can inspect database records but does not control the user's device or the JavaScript delivered to it. A compromised app script, browser extension, or device can access plaintext while the user is unlocked. Do not claim protection against those threats. A security review is required before calling this production-safe.
