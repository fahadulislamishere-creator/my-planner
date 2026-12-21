# E2EE integration readiness checklist

This document describes the current feature-branch state. It is not an activation or deployment instruction.

## Implemented groundwork

- WebCrypto AES-GCM planner envelopes with account-bound authenticated data.
- Password and recovery-key wrapping, non-extractable IndexedDB device keys, and lock/unlock lifecycle.
- Fail-closed local/cloud storage boundary and encrypted planner adapter.
- Supabase key-envelope repository and isolated RLS migration.
- Recovery setup state machine and controller, including confirmation before sync readiness.
- Recovery-code access is exposed only while setup awaits the user's confirmation; it becomes unavailable after confirmation or lock.
- Recovery setup, app-session, onboarding coordinator, and a centralized runtime factory now connect the Worker KDF, Supabase repository, planner controller, recovery controller, and account lock lifecycle. Runtime factory tests cover dependency wiring and lock/dispose. The runtime factory is not wired into `index.html`.
- Strict legacy-backup parsing and non-destructive migration preparation.
- Explicit migration preview, confirmation, and encrypted-destination writer contract.
- Vendored `argon2-browser` 1.18.0 candidate, MIT license, embedded-WASM loader, and same-origin dedicated Worker; Chromium tests compare Argon2id output against pinned `hash-wasm@4.13.0`, verify no external `argon2.wasm` request, and test Worker cancellation. The Worker/browser smoke suite passed in CI on this feature branch; this vendor remains an integration candidate, not an independently audited production selection.
- Unit tests plus Chromium tests for IndexedDB key persistence and encrypted local planner storage.

## Activation blockers — all must pass

1. **Application wiring:** `index.html` still owns plaintext local/cloud load, save, merge, and realtime paths. Replace every planner-data path together; no mixed encrypted/plaintext operation.
2. **Onboarding UX:** controller groundwork exists, but `index.html` still has no E2EE onboarding UI. Add password unlock, first-time recovery-code display, confirmation challenge, resume-after-reload, recovery-code entry, account-switch locking, and clear error/retry states.
3. **Legacy migration UX:** provide file selection/backup validation, preview, exact source selection, verified preparation, explicit confirmation, encrypted save, and post-save readback. Never auto-delete or overwrite the legacy source.
4. **Offline and multi-device behavior:** preserve local-first editing, compare-and-set cloud conflict handling, encrypted realtime decode, reconnect sync, and stale-device recovery.
5. **Supabase integration:** apply the SQL migration only in a disposable project first; verify RLS with two authenticated users, unauthenticated requests, and owner/non-owner SELECT/INSERT/UPDATE/DELETE attempts.
6. **KDF performance and provider selection:** browser Worker/WASM smoke tests pass on Chromium CI, but the vendored implementation remains an audit candidate. Verify provenance/source-to-binary reproducibility and license, independently review the implementation, benchmark on representative low-end mobile devices, and choose defensible parameters before enabling password operations broadly.
7. **Security review:** review the vendored Argon2 implementation, envelope/version handling, recovery-code entropy and storage, logging/error surfaces, XSS exposure, and key lifecycle. Automated tests are not a substitute for an independent cryptographic review.
8. **Browser/device matrix:** test supported Chromium, Firefox, Safari/iOS, Android WebView/PWA, IndexedDB persistence/eviction, private browsing, storage quota failures, and offline restart.
9. **Backup and rollback:** document encrypted export/recovery and migration rollback. A database rollback must not strand users whose only current copy is encrypted.
10. **Release gate:** all CI, disposable Supabase integration, manual recovery drills, and a verified backup must pass before production migration, merge, or deployment.

## Safety status

- Feature branch only.
- `index.html` is not wired to E2EE; the live app still uses plaintext local and cloud planner storage.
- Production Supabase project `qapcnluskmyfewssbsfi` schema and planner rows are unchanged.
- The separate Supabase project `pjnrlcijgwcwmjwtvhnp` has the `planner_e2ee_keys` schema and owner-scoped RLS policies applied. This is not yet a completed two-authenticated-user integration test, and the project has not been proven disposable or billing-free.
- No merge to `main` and no deployment.
- Keep the pull request Draft until every activation blocker is closed.
