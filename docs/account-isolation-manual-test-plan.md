# Account Isolation and Legacy Data Manual Test Plan

## Purpose

Validate the account-scoped browser storage groundwork before any planner-data encryption is integrated. These checks are manual browser tests; they do not establish that data is encrypted.

## Safety rules

- Use disposable test accounts and non-sensitive sample planner data.
- Do not run destructive tests against a real account or production data.
- Keep the existing unscoped legacy keys intact during inspection.
- Do not clear all browser storage until any needed legacy data has been exported and verified.
- This plan does not authorize a production migration, schema change, merge, or deployment.

## Test setup

1. Use a fresh browser profile or a dedicated test browser.
2. Open Developer Tools and inspect Application/Storage > Local Storage.
3. Prepare two disposable accounts, A and B.
4. Add clearly distinguishable sample tasks to each account (for example, `A-only sample` and `B-only sample`).
5. Record the account IDs used for the test so the corresponding `myplanner:<encoded-user-id>:` keys can be identified.

## Test cases

### 1. Account A → Account B → Account A

1. Sign in as A and add `A-only sample`.
2. Sign out, sign in as B, and add `B-only sample`.
3. Confirm B cannot see A's task and A cannot see B's task after switching back.
4. Sign out and back into each account once more.
5. Confirm each account still sees only its own sample data.

**Pass:** account data remains isolated through repeated switching and reloads.

### 2. Legacy unscoped data is not silently imported

1. In a disposable browser profile, create a harmless legacy key such as `myplanner` containing a recognizable test snapshot.
2. Sign in to a disposable account with no account-scoped data.
3. Confirm the legacy snapshot is not silently loaded into that account.
4. Confirm the original legacy key remains unchanged.

**Pass:** old unscoped data is neither silently assigned to an account nor deleted.

### 3. Offline edits and pending sync

1. Sign in as A while online and wait for sync to finish.
2. Go offline using browser DevTools.
3. Add and edit a sample task.
4. Reload while offline and confirm the local edit remains.
5. Restore connectivity and wait for sync.
6. Reload online and confirm the edit remains.

**Pass:** offline edits survive reload and later sync without being attributed to another account.

### 4. Delayed response during account switch

1. Use network throttling in DevTools.
2. Start a cloud load for A.
3. Before it completes, sign out and sign in as B.
4. Wait for the delayed A request to finish.
5. Confirm no A data appears in B's planner.

**Pass:** a stale response from A cannot hydrate B's visible planner state.

### 5. Realtime event isolation

1. Sign in as A in one browser session and B in another.
2. Trigger a harmless planner update for A.
3. Confirm B's planner does not change.
4. Switch the first session from A to B while updates are occurring.
5. Confirm late events from A do not appear in B.

**Pass:** realtime updates remain scoped to the active account and stale events are ignored.

### 6. Local storage write failure

1. In a disposable browser profile, simulate storage denial or quota exhaustion where practical.
2. Attempt a harmless planner edit.
3. Observe the app's status/error behavior.
4. Restore normal storage and reload.

**Pass:** the app reports or safely handles the failure; it does not claim a local save succeeded when it did not.

### 7. Cloud merge regression

1. Start with the same baseline on a disposable account in two browser sessions.
2. Make a non-overlapping edit in each session.
3. Allow both sessions to sync.
4. Reload both sessions and inspect the resulting planner state.
5. Repeat with an intentional same-item conflict and record the current conflict behavior.

**Pass:** non-overlapping edits are preserved; conflict behavior is understood and does not silently discard unrelated data.

### 8. Backup and legacy recovery rehearsal

1. Use the app's explicit backup export on a disposable account.
2. Confirm the exported file contains the expected sample data and can be parsed.
3. Preserve the file outside the browser profile.
4. In a separate disposable profile, rehearse the documented/manual restore route, if available.
5. Record any missing import path or ambiguity before attempting recovery on a real account.

**Pass:** a backup can be independently verified and the recovery path is documented. If no import route exists, mark this test blocked rather than improvising a restore.

## Result log

For each test record:
- Browser and version:
- Device / OS:
- Test account labels (A/B only; do not record passwords):
- Date:
- Pass / Fail / Blocked:
- Observed behavior:
- Console or network errors:
- Follow-up issue:

## Important limitations

- Account-scoped localStorage keys are namespacing, not encryption. Values remain readable to scripts running in the page and to anyone with access to the browser profile.
- These manual tests do not prove Supabase Row Level Security, database grants, PostgREST JSONB filtering, or atomic concurrency behavior.
- E2EE remains a prototype and is not wired into the app's local/cloud/realtime data paths.
- Do not enable E2EE, migrate legacy data, or deploy based only on passing this checklist.


## User-reported result log (2026-12-21)

These results were reported by the app owner after testing with existing accounts; they were not independently reproduced by CI.

**Scope qualification:** These manual checks were performed by the owner on the published GitHub Pages app (`main`), not on the unpublished `security/e2ee-phase2` branch. They validate the observed live-app behavior only; they do not validate the branch's account-scoped storage changes or its E2EE prototypes.

| Test | Result | Observation |
|---|---|---|
| Account A → B → A | PASS | Account data remained separated after switching. |
| Offline edit/reload/reconnect | PASS | Offline task persisted and synced after reconnect. |
| Realtime update | PASS | Same-account update appeared in the second browser session in about one second. |
| Backup export | PASS | Version-1 JSON export was readable and contained planner data. |
| Backup restore | BLOCKED | No validated import/restore path is available in the app. |
| Legacy unscoped data non-import | NOT TESTED | Still requires a disposable browser profile. |
| Delayed response during account switch | NOT TESTED | Still requires controlled network throttling. |
| Local storage write failure | NOT TESTED | Still requires a safe disposable profile/storage-failure simulation. |
| Cloud merge regression | NOT TESTED | Concurrent edit/conflict behavior still needs a dedicated test. |

Do not include actual personal backup contents, task names, diary text, prayer details, credentials, or account IDs in test reports. Keep the plaintext backup private.


## Branch CI verification update (2026-12-21)

- E2EE crypto/browser workflow run #201: **PASS** on PR head `09fdacc278c32a8819405aa328d0fffdc02012a8`.
- Health progress browser smoke workflow run #76: **PASS** on the same PR head.
- These are automated branch CI results. The user-reported manual checks above were performed on published `main`, not this branch; do not treat them as branch test results.
- A safety backup of the current branch head was created before this documentation update: `backup/e2ee-before-final-scope-review-2026-12-21`.
