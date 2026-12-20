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

## Isolated session-lifecycle prototype

`e2ee-session.js` provides a standalone state controller with `locked`, `restoring`, `unlocking`, `unlocked`, and `error` states. It supports same-device key restore, password-envelope unlock, first-device initialization, explicit lock/sign-out, and stale-operation protection during account switches or sign-out. Passwords are passed through call scope only; raw DEK bytes are zeroized after import. The module is not loaded by `index.html` and does not call Supabase or touch planner data. `tests/e2ee-session.test.cjs` covers initialization, restore, account binding, sign-out, invalid identities, and asynchronous race cases.

This prototype is a lifecycle foundation, not an application integration or a security audit.

## Isolated authentication/unlock gate prototype

`e2ee-auth-gate.js` now orchestrates the existing session controller without retaining passwords or touching planner data. Restored sessions attempt IndexedDB key restore and remain locked with a `password-required` reason when no device key exists. Password unlock fetches the account's existing envelope and fails closed if it is missing; it never silently treats a legacy account as a new account. A separate explicit `initializeNewAccount()` path refuses to overwrite an existing envelope, persists the new password envelope before invoking the planner-load callback, and locks on persistence failure. All asynchronous paths use an operation generation to ignore stale completion after sign-out/account switch. The module is not wired into `index.html`, Supabase, or the live app. `tests/e2ee-auth-gate.test.cjs` covers restore, password unlock, missing-envelope behavior, explicit initialization order, duplicate initialization protection, and sign-out races.

This is an integration seam and testable prototype only; it is not an application authentication integration or security audit.

## Required integration sequence

1. **Unlock lifecycle before data-path changes**
   - Add an explicit locked/unlocked account state. The isolated `e2ee-auth-gate.js` prototype now models this gate; it still needs UI and Supabase envelope adapter integration.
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


## Data-path audit (2026-12-20)

The branch's current index.html was inspected without modifying application code. The concrete call flow confirms these integration hazards:

- enter(u) calls localLoad() before any E2EE unlock step, then immediately attempts cloudLoad() and subscribes. A locked account therefore needs a gate before both local decryption and cloud access, not merely a prompt added after entry.
- local() writes the complete planner JSON as plaintext under the account-scoped data key. localLoad() parses it directly into live state. The same localStorage namespace also holds cloud_base, which contains a second plaintext copy of planner content; encrypting only data would leave the merge baseline exposed.
- cloudLoad() reads planner_data.data, merges it directly with local state, and may call cloudSave(). cloudSave() re-reads, merges, then inserts/updates a plain object in planner_data.data. The encryption boundary must wrap both the read and write sides while preserving the current compare-and-set/update timestamp behavior.
- subscribe() currently assigns p.new.data directly to planner state. Realtime must become asynchronous decrypt-and-validate work, protected by the existing account-generation guard and a new unlock/session-generation guard.
- The password exists in the sign-in and sign-up handlers, but enter(u) receives only the user object. The restored-session path calls enter(data.session.user) without a password. Password use must therefore be a one-time, in-memory unlock input; it must never be retained for later sync or stored in browser storage.
- The existing backup export serializes the in-memory planner state as plaintext JSON. That behavior must remain clearly marked as sensitive or gain a separate encrypted export before E2EE is offered to users.

### Safe next integration order

1. Build a narrow authentication/unlock gate that can be tested independently. Password login should unlock or initialize the key before loading planner data; restored sessions should restore the IndexedDB key or remain locked and request the password.
2. Add encrypted local cache and encrypted merge-baseline handling as a single coherent unit. Preserve the legacy keys untouched and fail closed on malformed ciphertext.
3. Adapt cloud load/save with decrypt-before-merge and encrypt-before-write while retaining optimistic concurrency checks and account-generation guards.
4. Adapt realtime last, with stale async decrypt results discarded after account switch, sign-out, or relock.
5. Add encrypted backup/restore and recovery-key UX, then migration tooling and controlled compatibility rollout.

No application code, database schema, live data, or deployment was changed by this audit. The existing app remains plaintext and E2EE remains disabled.


## Auth gate prototype implementation notes

- Added `e2ee-auth-gate.js` and `tests/e2ee-auth-gate.test.cjs` on `security/e2ee-phase2`.
- The gate does not retain the password, write planner data, or change Supabase. It invokes an injected `onUnlocked` callback only after session restore/unlock succeeds and, for new accounts, after envelope persistence succeeds.
- Existing accounts with no envelope fail closed. Account initialization is a separate explicit method and cannot replace an existing envelope.
- Application code, database schema/data, `main`, and deployment remain unchanged. E2EE remains disabled.


## Auth-gate failure cleanup

If device-key restore or password unlock succeeds but the planner-load callback fails, the auth gate now locks the session and revokes the in-memory DEK. Separate regression tests cover both paths. The application callback must still clear any partially hydrated plaintext planner state when a load fails; the prototype does not yet own application state.


## Supabase envelope-storage design

- Read-only project mapping confirmed that this branch's configured Supabase URL points to project `qapcnluskmyfewssbsfi` (display name: **My planner Project**). A second connected project named **My Planner** is not the URL configured in this branch.
- The mapped project's `planner_data` table has RLS enabled and owner-scoped SELECT/INSERT/UPDATE/DELETE policies. Existing rows remain plaintext legacy data.
- Proposed separate envelope-table structure, RLS/grant requirements, atomic conditional confirmation, and rollout safeguards are documented in `docs/e2ee-envelope-storage-design.md`.
- This is a proposal only. No Supabase schema, policy, data, or live application code was changed.


## Expanded plaintext data-flow audit

The current `index.html` storage helpers show that:
- `local()` serializes the entire `state` object to account-scoped localStorage key `data`. That object includes tasks, tracking, reading/books, classes, shopping and other planner modules.
- `setCloudBase()` serializes the merge baseline to a separate `cloud_base` key. It is a second copy of private planner data and must be encrypted independently; encrypting only `data` is insufficient.
- `exportPlannerBackup()` intentionally emits a plaintext JSON backup today. Under E2EE this must remain an explicit user-triggered plaintext export with a clear warning, or gain a separate encrypted-backup option. Never silently export ciphertext while presenting it as a normal readable backup.
- Notification de-duplication keys are stored separately as `notified`; they are operational metadata rather than the planner payload, but should remain account-scoped and should not contain task titles.

The integration gate must run before `localLoad()`, cloud reads, realtime subscription, merge, render, and every write path. A failed unlock or decrypt must clear any partially hydrated planner state and keep all planner data access locked. This remains a design requirement; no application wiring has been done.
