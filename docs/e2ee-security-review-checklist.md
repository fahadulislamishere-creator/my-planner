# E2EE security review and release checklist

Status: review checklist only. No application integration, Supabase migration, or production rollout is authorized by this document.

## Current security boundary

The current branch contains isolated cryptographic, session, and recovery-flow foundations. They are not loaded by the production planner entry point and do not encrypt planner data in normal app use. Existing planner data, local cache, merge baseline, realtime payloads, and JSON exports remain plaintext.

The prototype protects ciphertext at rest only after a complete integration. It cannot protect plaintext while the app is unlocked from a compromised device, browser extension, or malicious script delivered by the hosting origin.

## Threats and required controls

| Threat / failure | Required control before rollout |
| --- | --- |
| Wrong account opens another account's ciphertext | Bind authenticated user ID and envelope purpose/version into AES-GCM additional authenticated data; test cross-account failures. |
| Password guessing against wrapped DEK | Argon2id with bounded, reviewed parameters; benchmark low-end phones; rate-limit online authentication separately. |
| Recovery code lost | Explain that password reset cannot recover the DEK; require offline recovery-code confirmation and a tested recovery procedure. |
| Recovery code or raw key leaks | Never log, transmit in URLs, put in analytics, localStorage, or crash reports; clear UI state on sign-out/account switch. |
| Old client overwrites encrypted data | Add a server-enforced format/compatibility gate before any account can be marked encrypted. |
| Partial setup or network failure | Never generate a replacement key over an existing envelope/ciphertext. Persist and read back setup state before enabling sync. |
| Browser storage cleared | Require password or recovery-code unlock on that device; never claim cloud backup alone can restore the DEK. |
| Local cache or merge baseline leaks | Encrypt local cache and merge baseline, not only Supabase writes; decrypt before merge and encrypt after merge. |
| Realtime or backup path bypasses encryption | Encrypt/decrypt realtime payloads and provide explicit encrypted backup or clearly warned plaintext export. |
| Cross-account async race | Invalidate in-flight work on sign-out/account switch and test delayed operations. |
| Key-envelope deletion or replacement | No ordinary client DELETE; rotate envelopes through explicit verified workflows only. |
| Compromised app origin | Document this residual risk; consider integrity controls and independent review of the deployment/update pipeline. |

## Interrupted first-time setup: unresolved design decision

The current controller intentionally fails closed after a page reload if a device key exists but server envelopes are missing. This avoids silently creating a different DEK and permanently losing access to data. A proposed resumable lifecycle is documented in `e2ee-interrupted-setup-resume-proposal.md`: it uses a temporary recovery-key envelope encrypted under the password-derived wrapping key and requires password re-entry after reload. This is design-only and has not been implemented or security-reviewed.

Do not solve this by storing the printable recovery code, raw recovery key, or password in browser storage. A safe resumable design needs an explicit server-side setup lifecycle (for example, a pending/confirmed state) and a reviewed rule for rotating an unconfirmed recovery envelope without invalidating a code the user may already have saved. The schema proposal currently has no setup-state field. Until that design and reload tests exist, interrupted setup after reload must remain blocked and clearly explain the manual recovery/support path.

## Required test matrix before app integration

- Chromium desktop: crypto, IndexedDB non-extractable CryptoKey persistence, recovery, reload, sign-out, account switching. A simulated reload with a stored device key but missing server envelopes must remain blocked and must not create or write a replacement key (now covered by the browser test).
- Android Chrome and iOS Safari: IndexedDB CryptoKey persistence, storage eviction behavior, KDF memory/time limits, background/foreground transitions.
- Firefox and desktop Safari: WebCrypto and IndexedDB compatibility.
- Two independent test accounts: cross-account envelope and ciphertext rejection; no cross-user row access.
- Network faults: envelope write failure, read-back mismatch, offline unlock, interrupted save, duplicate concurrent setup.
- Data lifecycle: password change (rewrap only), recovery-key rotation, export/import, device removal, account deletion.
- Planner lifecycle: local edits, offline merge, cloud sync, realtime updates, conflict resolution, and backup/restore.
- Old-client compatibility: a pre-E2EE client must not be able to overwrite or downgrade an encrypted account.
- Independent security review of cryptographic design and vendored Argon2id implementation.

## Release gates

1. Finish and pass unit plus real-browser tests.
2. Resolve interrupted setup across reloads and recovery-code confirmation semantics.
3. Review and test the key-envelope schema, grants, RLS, and Data API exposure in a disposable Supabase project with two accounts.
4. Implement a versioned compatibility gate and complete encrypted local/cloud/realtime/backup paths on a separate test branch/account.
5. Back up and verify existing plaintext data before any migration; read back and decrypt the migrated copy before considering old copies for removal.
6. Obtain independent security review and explicit user approval.
7. Only then plan a separate production rollout. No production SQL, migration, merge to main, or deployment is implied here.
