# E2EE migration, rollback and sync release protocol

Status: engineering handoff; NOT production-ready and NOT approved for production execution.

## Verified facts
- The app's current `planner_data` row uses `user_id` (UUID primary key), `data` (JSONB), and `updated_at` (timestamp).
- Existing owner policies restrict SELECT, INSERT, UPDATE and DELETE on `planner_data` to `auth.uid() = user_id`.
- The separate E2EE test project `pjnrlcijgwcwmjwtvhnp` has the `planner_e2ee_keys` schema and owner-scoped RLS policies applied, but two-authenticated-user PostgREST/RLS integration testing is incomplete.
- The production project `qapcnluskmyfewssbsfi` and its planner rows have not been changed by this feature branch.
- The current app still reads/writes plaintext planner data in local storage and `planner_data`; E2EE modules are not loaded by `index.html`.

## Key-table proposal
`supabase/e2ee-schema-proposal.sql` is a reviewable DDL proposal matching the current repository field names. It is not a timestamped production migration. The separate test project's schema application does not establish live RLS correctness; validate it with two independent authenticated users before considering integration complete.

## Required migration state machine
1. **Preflight:** authenticated user ID must match the planner row; verify E2EE support, browser crypto and quota; reject unsupported/corrupt records without writes.
2. **Backup:** preserve the exact legacy localStorage bytes and cloud JSONB value plus `updated_at`; calculate a content digest; never overwrite the only plaintext copy.
3. **Preview:** decrypt/parse legacy state locally, show record counts and validation warnings; do not upload or delete.
4. **Prepare keys:** create password and recovery envelopes; require the recovery-code challenge before enabling sync.
5. **Encrypt locally:** encrypt the full validated state; decrypt it back and compare a canonical digest before writing the new local cache. Retain the backup until cloud verification succeeds.
6. **Cloud compare-and-swap:** only replace the exact legacy row version observed in preflight. Abort on any changed `updated_at`, missing row, malformed state, or unsupported record. Never blindly upsert over a concurrent writer.
7. **Read-back verification:** fetch the encrypted row, verify account binding, decrypt it, and compare canonical digest. Only then mark migration complete.
8. **Commit:** store a migration receipt (version, account, old/new digests, cloud version, timestamp) without storing plaintext or keys. Keep a recoverable encrypted export.
9. **Rollback:** only restore the preserved legacy cloud value if the current cloud version still equals the exact encrypted version written by this migration. If it changed, stop and require conflict resolution; do not overwrite newer data. Restore local bytes only for the same account and only after confirming the backup digest.
10. **Cleanup:** plaintext backup deletion is a separate, explicit user action after successful verification and a recovery test. Never silently purge.

## Encrypted sync and realtime contract
- Treat realtime as an invalidation/update hint, not as an authoritative merge command.
- Verify row owner, envelope format/version, account binding, and authenticated unlocked session before decrypting.
- Keep a last-known encrypted cloud version. Use compare-and-swap on `updated_at` for every cloud write.
- On a version conflict, fetch/decrypt the latest cloud state and present a deterministic merge/review path. Do not silently choose local or cloud state.
- Ignore duplicate/older realtime versions; serialize writes per account; discard async results after account switch or lock.
- Never merge ciphertext objects. Merge only validated decrypted planner state, then encrypt a fresh envelope with a fresh nonce.
- Reject plaintext records once the account has opted into E2EE; preserve the backup and surface a recoverable migration error.

## Mandatory qualification before wiring index.html
- Disposable Supabase project: verify RLS with two real authenticated users, test insert/read/update/CAS and recovery confirmation.
- Contract tests against real PostgREST responses: `maybeSingle()`, JSONB equality, zero-row CAS, 23505 insert race, update response shape and realtime payload shape.
- Browser tests: setup, reload/resume, lock/unlock, account switch during KDF, quota failure, corrupt cache, corrupt envelope, stale realtime, concurrent tabs, offline/reconnect, backup/restore and rollback.
- Legacy migration: local-only and cloud-only data, both copies divergent, stale cloud version, quota failure, interruption at every state transition, and rollback refusal after a newer writer.
- End-to-end regression: every existing planner feature, sign-out, session restore, multi-user isolation, PWA offline behavior and mobile layout.

## Release decision
Do not load E2EE scripts from `index.html` or redirect existing plaintext reads/writes until every gate above passes. No production DB migration, production data mutation, merge to main or deployment is authorized by this engineering branch work. Physical iOS/Android performance qualification and an independent security audit remain external release gates.

## Implemented isolated cloud migration coordinator

`e2ee-cloud-migration.js` provides a dependency-injected coordinator for the cloud portion of the legacy migration. It is not loaded by `index.html` and does not directly call Supabase. Before preparing a candidate it checks that the authenticated account owns the exact cloud row and that its data matches the legacy snapshot, then requires `preserveBackup(accountId, backupId, exactLocalBytes)` to confirm durable preservation of the exact local backup. Commit requires explicit confirmation, verifies the prepared candidate, writes only through an injected compare-and-swap operation, reads the encrypted row back, and decrypts/compares it before reporting success. If verification fails after a write, rollback is attempted only through `restoreLegacyCAS(accountId, exactEncryptedVersion, originalRow)`; a newer cloud version must cause rollback refusal.

The adapter functions are deliberately injected because the real PostgREST response shape and transaction behavior still need verification against a disposable Supabase project. Unit tests use an in-memory mock only; they do not establish live database compatibility. The module keeps the backup reference and candidate in memory during the current page lifetime; the injected backup provider must persist the exact bytes durably before preparation returns.

## Supabase envelope repository identity guard

The browser repository now calls `supabase.auth.getUser()` before every key-envelope read, insert, or recovery-confirmation update and requires the returned authenticated user ID to equal the requested account ID. It also validates pending/confirmed envelope shape before insert. This is defense in depth only: PostgreSQL RLS remains the authoritative access control, and a mocked client test is not a substitute for two-user PostgREST/RLS testing against the provisioned test project.
