# E2EE Mobile Qualification Protocol

Status: protocol prepared; **no physical Android or iOS device measurements have been performed**.

## Required device matrix
- Android: entry-level device (4 GB RAM or less) and mid-range device; Chrome stable and installed PWA.
- iOS: oldest supported iPhone available; Safari and Add-to-Home-Screen PWA.
- Record exact model, OS build, browser version, available RAM, battery/thermal state, network, and test date.

## Repeatable scenarios
1. Fresh account setup and recovery-code confirmation.
2. Password unlock after cold browser restart.
3. Same-device IndexedDB key restore.
4. New-device password unlock and recovery.
5. Lock during active KDF; verify locked UI and stale-completion rejection.
6. Offline save, reconnect, conflict, and realtime update.
7. Background suspension/resume and iOS app switching.
8. Storage pressure, IndexedDB eviction, and private-browsing failure.
9. Small, typical, and stress-sized planner fixtures.

## Measurements
- Argon2id wall time: five runs per parameter set; report median and p95.
- Peak memory only where platform tooling exposes it; never infer memory from timing.
- Main-thread responsiveness, time-to-interactive, thermal warnings, Worker termination.
- IndexedDB persistence and restart recovery.
- After activation, verify no plaintext planner payloads in localStorage, IndexedDB, network requests, or logs.

## Acceptance
- No app freeze or browser termination.
- Agree a KDF target before testing; report actual median/p95 and do not weaken security solely to meet a time target.
- Missing device/browser scenarios remain release blockers.
- Attach raw measurements and logs to release review.

Desktop Chromium CI is not a substitute.
