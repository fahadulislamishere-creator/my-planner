# Recovery-flow controller

Status: isolated branch-only orchestration module. It is not loaded by index.html and does not enable planner sync.

## Responsibilities

- Inspect server envelopes before setup. Existing envelopes are never replaced by automatic initialization.
- Block initialization when a device key exists but its server envelope is missing.
- Store the non-extractable device key before attempting the envelope write. If the write fails, retain the same setup material in memory for retry; after a reload, an orphaned device key fails closed rather than generating a new key.
- Require successful envelope read-back and planner-decryption verification before showing the recovery code.
- Keep sync disabled until the user completes a two-character challenge at distinct, cryptographically random positions in the recovery code. Clear the code and pending setup from controller memory after confirmation, sign-out, or account switch.
- Recovery requires an existing recovery envelope, stores the recovered device key, and verifies planner decryption before returning a sync-eligible state.
- Wrong-code and decryption failures leave the flow locked and never replace server envelopes.

## Adapter contract

The controller accepts injected adapters for envelope reads/writes, device-key presence/storage, setup creation, recovery, and planner-data verification. This keeps the state machine testable without connecting it to Supabase or application data paths. Adapters must use the real crypto module and IndexedDB only when a separately reviewed integration is approved.

## Limits and next gates

- A pending setup stores a temporary password-protected recovery-key envelope alongside the password and recovery DEK envelopes. After reload, the controller requires password re-entry, loads the existing local non-extractable device key, reconstructs the same recovery code, and verifies planner decryption before showing it again.
- Setup confirmation is not complete until the adapter performs an atomic compare-and-set transition from `pending` to `confirmed`, clears the temporary envelope, and the controller reads back that confirmed state. The adapter must reject stale/concurrent confirmation attempts. Confirmation retries first read the server state: if the same password/recovery envelopes are already confirmed and the temporary envelope is cleared, the controller safely completes without repeating the compare-and-set. A different setup or stale envelope fails closed.
- If the local device key or pending envelope is missing, the password is wrong, or confirmation/read-back fails, the controller remains locked or awaiting confirmation; it never creates a replacement DEK.
- The in-memory recovery code is cleared by controller sign-out/account reset, but the host UI must also clear any rendered copy and revoke download object URLs.
- This controller is not yet integrated with authentication, local cache, merge baseline, cloud sync, realtime, or export.
- Recovery now verifies that the recovered key decrypts planner data before storing that key in IndexedDB.
- Node tests cover failed device-key storage retries, envelope write/read-back failures, a server-commit/read-back-outage retry, randomized distinct challenge positions, confirmation gating, wrong recovery codes, account switching and stale async setup.
- A Chromium browser test exercises real AES-GCM password, recovery, and pending-recovery envelopes plus IndexedDB key persistence, including the rule that a wrong recovery code must not persist a key. It also reconstructs a fresh controller after a simulated reload with a persisted device key but no server envelope, and asserts that setup remains blocked without creating or writing a replacement key.
- Before application integration: define interrupted-setup resume across reloads, review accessible recovery confirmation, test low-end mobile browsers, and obtain an independent security review of the Argon2id dependency and overall design.
