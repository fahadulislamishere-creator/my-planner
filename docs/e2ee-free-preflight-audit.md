# E2EE Free Preflight Audit

Date: 2026-12-21
Branch: `security/e2ee-phase2`
Scope: read-only source review and free CI/browser checks only.

## Environment and cost boundary

- No disposable Supabase project or paid branch was created.
- No SQL was executed and no database schema, RLS policy, grant, or row was changed.
- No production data was read or modified during this preflight.
- No merge, deployment, or live application change was performed.
- A Git backup branch was created before this review: `backup/e2ee-before-integration-review-2026-12-20`.

## Latest branch verification

- Latest branch head at this update: `302851d0c226208a1dce7a6c154b92a822de8430`.
- GitHub Actions E2EE run #206 completed successfully on head `3335d8289ec34cf35a29c4abe8b560ffc331838a`; the crypto/session unit-test step, pinned Chromium installation, and real-browser IndexedDB test step all passed. Health progress browser smoke run #78 also completed successfully on the same head.
- A pre-review backup branch was created at the earlier reviewed head: `backup/e2ee-before-final-review-2026-12-21`. A further scope-review backup was created at the previous reviewed head: `backup/e2ee-before-final-scope-review-2026-12-21`. A final backup branch was created before the latest documentation refresh: `backup/e2ee-final-doc-refresh-2026-12-21`.
- Added `tests/backup-export-warning.test.cjs` and included it in the E2EE CI test command. The test checks that plaintext backup confirmation appears before serialization/download and that cancellation exits early.
- The backup warning change is limited to the existing explicit JSON export flow; it does not encrypt the file or change the backup format.
- CI success does not replace manual legacy-data/account-switch tests, real Supabase integration, cross-device compatibility, or independent security review.

## Verified repository state

- Draft PR #18 remains open, draft, and unmerged; head is `302851d0c226208a1dce7a6c154b92a822de8430`.
- E2EE run #206 and Health progress browser smoke run #78 both completed successfully on PR head `3335d8289ec34cf35a29c4abe8b560ffc331838a`. Both workflow runs report success.
- These CI results cover the isolated E2EE prototypes and browser IndexedDB/recovery tests, not the live planner app's Supabase or cross-browser integration.
- The E2EE helpers remain prototypes and are not imported by `index.html`.

## Free static review findings

### 1. Account-scoped local storage is not E2EE

The branch changes planner cache and sync metadata from shared legacy keys to account-scoped keys:
`myplanner:<encoded-user-id>:data`, `cloud_base`, `pending`, `cloud_updated_at`, and `notified`.

This is useful isolation groundwork, but values remain plaintext JSON. It must not be described as encryption or as E2EE.

### 2. Legacy local data is deliberately not auto-imported

The branch leaves legacy keys such as `myplanner`, `planner`, `myplanner_cloud_base`, and older sync markers untouched. This avoids silently assigning one user's old local data to whichever account signs in first.

Before users rely on the new namespace, test and document a user-controlled legacy recovery/import flow. The current branch has backup/merge UI flags, but a complete end-user migration walkthrough has not been validated here.

### 3. E2EE gate is still absent from application data paths

`enter(u)` currently calls `localLoad()`, then `cloudLoad()`, then `subscribe()` without an E2EE unlock gate. The local cache, cloud payload, merge baseline, realtime updates, and JSON backup remain plaintext. Do not activate E2EE or migrate real accounts until the gate precedes every planner-data read/write/render path.

### 4. Supabase envelope adapter is contract-tested only

`e2ee-supabase-repository.js` uses a conditional UPDATE with filters on user ID, pending status, and the expected JSONB envelope. Its mock tests establish the intended query-builder calls, not actual PostgREST JSONB serialization, RLS behavior, database concurrency, or grants. Those require a disposable database or local Supabase stack; they cannot be honestly marked passed from static review.

## Free tests to run before any integration

1. **Legacy recovery:** create a legacy local planner snapshot, sign in as account A, export and verify it remains untouched; sign in as account B and confirm no data crosses accounts; exercise the documented manual import path.
2. **Account switching:** switch A → B → A with pending offline edits and verify each account's tasks, tracking, books, classes, shopping and merge baseline remain isolated.
3. **Stale async requests:** delay cloud read/write responses for A, switch to B, then release the responses; verify no A response updates B's UI or storage.
4. **Realtime isolation:** simulate a delayed A event after switching to B; verify it is ignored.
5. **Storage failures:** simulate quota/private-mode errors and malformed local JSON; ensure the app does not silently overwrite recoverable data.
6. **Merge regression:** test first login, legacy local/cloud mismatch, pending offline edits, concurrent cloud update, conflict and retry.
7. **E2EE boundary:** test locked reads/writes, wrong account, malformed envelope, tampered ciphertext, and no plaintext in local cache/cloud/realtime/export payloads after integration.
8. **Device compatibility:** repeat IndexedDB non-extractable CryptoKey restore and Argon2id performance checks on Android Chrome, iOS Safari, desktop Safari/Firefox/Chrome, including storage clearing and private browsing.


### 5. Backup export is plaintext

The current `exportPlannerBackup()` serializes the in-memory planner state directly into a downloadable JSON file. This is an explicit user action, but the exported file is plaintext and is not protected by the proposed E2EE envelope. Before E2EE release, the export UI must clearly warn users that the file contains readable personal planner data. An encrypted backup option should be designed separately; do not silently change the existing backup format or make recovery depend on an untested encrypted export.

### 6. Realtime and merge remain plaintext paths

The current `cloudLoad()`, `cloudSave()`, and realtime subscription read and write `planner_data.data` as ordinary planner objects. The merge baseline (`cloud_base`) is also stored as plaintext in account-scoped localStorage. Encrypting only the main cache or only the cloud row would leave these duplicate paths exposed. Integration must decrypt before merge and encrypt after merge, and must decrypt realtime payloads before applying them to state.

## Release blockers

- No real Supabase integration test for the envelope table/repository.
- No app-level E2EE unlock gate or encrypted local/cloud/realtime integration.
- No controlled legacy-data migration and rollback rehearsal.
- No Safari/iOS/Firefox or real-device CryptoKey persistence test.
- Vendored Argon2id dependency still needs maintenance/security review and low-end device performance benchmarking.
- No independent cryptographic/security review.

## Safe next step

Continue with free repository-side tests and a user-facing legacy-data recovery test plan. Keep E2EE disabled. A disposable Supabase environment is needed before claiming database/RLS/JSONB integration is verified.


## User-reported live-app manual checks (2026-12-21)

The user manually tested the existing GitHub Pages app with two existing accounts. Results below are recorded as user-reported observations, not independently reproduced by CI.

**Scope qualification:** These manual checks were performed by the owner on the published GitHub Pages app (`main`), not on the unpublished `security/e2ee-phase2` branch. They validate the observed live-app behavior only; they do not validate the branch's account-scoped storage changes or its E2EE prototypes.

- **Account A/B isolation — PASS (user-reported):** Account A used a normal Chrome profile; Account B was tested in a separate Brave/Incognito browser context. The user reported that each account saw only its own planner data.
- **Offline persistence and reconnect sync — PASS (user-reported):** An offline task survived reload while offline and synchronized after connectivity returned.
- **Account switching — PASS (user-reported):** Switching accounts and returning to each account preserved the separate account data.
- **Realtime update — PASS (user-reported):** With Account A open in two separate browser sessions, a task appeared in the second session in about one second without manual refresh.
- **Backup export/JSON readability — PASS (user-reported):** The user exported a version-1 JSON backup and confirmed it contained planner data. This verifies export only; it also confirms that the current backup is plaintext.
- **Backup restore — BLOCKED:** The app has no validated import/restore path. Do not attempt an improvised restore against a real account.
- **Legacy-key non-import, delayed stale-response race, storage-write failure, and cloud-merge conflict regression — NOT TESTED:** These remain outstanding manual checks.

Do not record the user's actual task titles, diary entries, prayer details, account identifiers, or backup contents in this audit. The backup file is sensitive plaintext and should remain private.

## Final review status

The free branch-side CI checks and documentation scope review are complete for this pass. Both workflows passed on the immediately preceding code head `3335d8289ec34cf35a29c4abe8b560ffc331838a`; the final commit only refreshes this audit document. No application integration, database, or deployment changes were made. The account-isolation and sync behavior observed by the user is encouraging, but it does not establish encryption. Keep E2EE disabled and keep PR #18 draft until the release blockers above are addressed.
