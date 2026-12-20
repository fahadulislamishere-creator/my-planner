# E2EE App Integration Plan

Status: isolated session-lifecycle, encrypted-storage-boundary, and non-destructive migration-preparation prototypes added on the security/e2ee-phase2 branch. None is wired into application authentication, planner persistence, database access, or live deployment.

## Existing integration points (security/e2ee-phase2)

- Authentication is initialized in `index.html` around `start()`; password sign-in and sign-up are handled by `#authform` and `#signup`.
- Account entry is centralized in `enter(u)`. It resets per-account in-memory state, loads local data, calls `cloudLoad()`, then subscribes to realtime changes.
- Local planner data is serialized by `local()` into the account-scoped localStorage key `data`. The merge baseline is separately serialized by `setCloudBase()` into `cloud_base`.
- Cloud reads and writes are centralized in `cloudLoad()` and `cloudSave()`, using `planner_data.data`.
- Realtime updates are applied in `subscribe()` directly from `p.new.data`.
- `e2ee-storage-boundary.js` now provides a standalone fail-closed adapter for independently encrypting/decrypting cloud and local-cache planner records. It rejects plaintext, wrong-account, malformed, or locked-state access; it is not yet used by `local()`, `cloudLoad()`, `cloudSave()`, or `subscribe()`.
- `e2ee-migration.js` prepares a separately verified encrypted candidate from a legacy local/cloud snapshot only after the caller supplies a backup reference. It decrypts the candidate for an in-memory equality check and never writes, overwrites, or deletes the legacy source. It is a migration primitive, not an automatic migration.
- Manual JSON backup is created in `exportPlannerBackup()` and currently contains plaintext planner state.
- The app currently uses the Supabase session restore path in `start()`; a restored session does not provide the user's password.

## Isolated session-lifecycle prototype\n\n`e2ee-session.js` provides a standalone state controller with `locked`, `restoring`, `unlocking`, `unlocked`, and `error` states. It supports same-device key restore, password-envelope unlock, first-device initialization, explicit lock/sign-out, and stale-operation protection during account switches or sign-out. Passwords are passed through call scope only; raw DEK bytes are zeroized after import. The module is not loaded by `index.html` and does not call Supabase or touch planner data. `tests/e2ee-session.test.cjs` covers initialization, restore, account binding, sign-out, invalid identities, and asynchronous race cases.\n\nThis prototype is a lifecycle foundation, not an application integration or a security audit.\n\n## Required integration sequence

1. **Unlock lifecycle before data-path changes**
   - Add an explicit locked/unlocked account state.
   - After password sign-in or sign-up, use the password only in memory to create/open the password-wrapped DEK; never persist it or log it.
   - On session restore, first attempt to load that account's non-extractable device key from IndexedDB. If absent, show an unlock prompt; do not fetch/decrypt planner data yet.
   - Ensure auth state callbacks cannot race or enter the same account twice while an unlock is pending.
   - On sign-out/account switch, clear in-memory references and lock the UI. Device key removal must be an explicit user choice, not an automatic destructive action.

2. **Encrypted local persistence**
   - Use `e2ee-storage-boundary.js` as the reviewed entry point to replace plaintext local planner state and merge baseline with versioned ciphertext envelopes. It currently offers independent `sealForLocalCache`/`openFromLocalCache` and `sealForCloud`/`openFromCloud` methods; app wiring and encrypted merge-baseline handling remain outstanding.
   - Keep only non-sensitive sync metadata (revision, timestamps, pending marker) outside encryption.
   - Existing plaintext local keys must be preserved for recovery until an explicit migration has been verified.
   - Do not treat parse/decrypt failure as an empty planner and overwrite the previous value.

3. **Cloud load/save/realtime**
   - Cloud load: validate envelope and account binding through the storage boundary, decrypt before merge.
   - Cloud save: merge only decrypted snapshots in memory, encrypt the final snapshot with a fresh nonce, and write only the envelope.
   - Realtime: validate and decrypt before applying; never pass ciphertext envelope objects into existing merge/render code.
   - Reject legacy plaintext rows once encryption mode is activated; old clients must not be allowed to overwrite encrypted rows.

4. **Backup and recovery**
   - Add encrypted backup/restore and clearly label plaintext export as sensitive, with a confirmation step.
   - Design and test recovery-key setup before any production migration. Password reset alone cannot recover the DEK.
   - The isolated recovery controller now supports pending setup resume: it requires password re-entry, the existing local device key, planner-data verification, and an atomic server `pending` → `confirmed` transition that clears the temporary password-protected recovery-key envelope. The real Supabase adapter/schema and UI wiring are still not implemented; keep sync disabled until those pieces exist. Never persist a plaintext recovery code or raw recovery key.
   - Password change must re-wrap the DEK; it must not re-encrypt all planner records.

5. **Migration and rollout**
   - Create a verified backup before converting any legacy local/cloud data.
- Use `e2ee-migration.js` to prepare and verify a candidate in isolation; the real backup creation, durable candidate storage, controlled account rollout, and operator confirmation still need app/backend integration.
   - Migrate one account in a controlled test environment, read back, decrypt, and compare before considering broader rollout.
   - Use an explicit schema/envelope compatibility gate and prevent old clients from writing plaintext.
   - Production migration and deployment require separate explicit approval.

## Blocking risks / prerequisites

- The current password is available in the sign-in/sign-up handlers but is not retained for `enter(u)`; session restore has no password. The unlock lifecycle must be designed without storing the password.
- Current local cache, merge baseline, cloud payloads, realtime handling, and JSON backup are plaintext. Encrypting only Supabase writes would leave sensitive local copies exposed and break merge semantics.
- Existing cloud rows and local caches may contain valuable data. Never overwrite or delete them during initial rollout.
- The vendored Argon2id candidate has passed a known-answer test, but is old and not independently audited. Security/maintenance review and low-end device benchmarks remain a prerequisite before user-facing activation.
- The storage boundary has Node contract tests and a real-Chromium AES-GCM/IndexedDB round-trip test planned in the browser suite; passing Chromium CI still does not establish Safari/iOS, Firefox, or real mobile-device compatibility.
- E2EE does not protect plaintext while the app is unlocked on a compromised device or against a compromised script delivered by the hosting origin.

## Acceptance tests before app integration

- New account creation, sign-in, sign-out, session restore, password reset, and account switching.
- Same-device reload unlock from IndexedDB; missing/corrupt key falls back to password prompt.
- Pending setup reload requires password re-entry, reconstructs the same recovery code from its temporary password-protected envelope, and atomically clears that envelope only after server-confirmed recovery-code confirmation.
- New device unlock with account password and correct DEK; wrong password/account is rejected.
- Local encrypted cache, cloud encrypted payload, realtime decryption, and merge conflict regression.
- Offline edits, reconnect, multi-tab updates, and concurrent-device writes.
- Legacy backup, migration interruption/retry, encrypted backup restore, and recovery-key restore.
- No password, raw DEK, plaintext planner JSON, or sensitive task title in logs or server payloads.
