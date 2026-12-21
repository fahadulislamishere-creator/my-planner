# E2EE App Integration — Batch 1 Status

This branch is based on the Argon2 Worker security candidate. It does not activate E2EE in the live planner.

## Completed in this batch
- Created a separate integration branch from the complete Argon2 Worker candidate.
- Added a static release guard documenting the current plaintext local/cloud/realtime paths and preventing accidental partial activation from being mistaken for completion.
- Prepared repeatable low-end Android/iOS qualification protocol.
- Prepared independent security audit handoff scope and reviewer deliverables.

## Why app wiring remains blocked
The current index.html still serializes planner state to localStorage, reads/writes plaintext planner_data.data, and directly applies plaintext realtime payloads. The E2EE adapter is fail-closed and rejects legacy plaintext. Replacing only one path risks data loss, broken merge behavior, or mixed plaintext/ciphertext records.

A safe complete integration must coordinate password sign-in and restored-session unlock UX; recovery setup before planner load; encrypted local cache and merge baseline; cloud load/save and realtime; legacy backup, preview, explicit migration, readback verification and rollback; encrypted backup/restore; lock lifecycle; and disposable Supabase migration plus two-user RLS tests.

The isolated controller deliberately refuses password-only initialization and fails closed when an account has no confirmed envelope. The app lacks the complete UI and migration flow to satisfy those requirements. Wiring it now could lock out existing accounts or risk data loss.

## External gates
- Physical Android/iOS benchmark: not performed; devices required.
- Independent security audit: not performed; qualified reviewer required.
- Disposable Supabase integration test: not performed against a provisioned disposable project.
- Production activation: intentionally blocked.

## Safety
No production Supabase schema or data changed. No merge to main, no deployment, and no provider activation.

## Additional adapter test coverage (2026-12-21)
- Added `tests/e2ee-planner-adapter-isolation.test.cjs` with mock-only coverage for two-account local/cloud separation, wrong-account local and cloud records, malformed local cache, plaintext cloud rejection, stale-version conflict handling, and realtime account binding.
- Updated the GitHub Actions unit-test step to discover every `tests/*.test.cjs` file automatically while excluding `*browser.test.cjs`; browser tests remain a separate Chromium step.
- No live Supabase requests are made by the new adapter tests.

## Verification status
- The previously observed successful workflow run (50713634783) completed its then-configured unit and Chromium test steps, with all six Chromium browser tests passing.
- That run predates the new adapter isolation test: its logged unit-test command did not include `e2ee-planner-adapter-isolation.test.cjs`.
- A fresh workflow run for the latest workflow commit has not appeared in GitHub Actions yet. Therefore the new six-test file and the auto-discovery command are committed but not yet CI-verified.
- No paid Supabase branch/project was created. No production database, main branch, or live deployment was changed.
