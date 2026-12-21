# Interrupted E2EE setup: resumable lifecycle proposal

Status: design proposal only. No code integration or database migration is performed by this document.

## Problem

First-time setup currently stores a non-extractable DEK in IndexedDB, then writes password and recovery envelopes to the server. If the page reloads after the device key is stored but before the envelope row is complete, the fresh controller cannot safely recreate the original DEK. It therefore fails closed.

This is the correct safety behavior, but the user experience needs a safe way to resume without storing a plaintext recovery code, raw key, or password in browser storage.

## Proposed approach: password-protected pending recovery material

During initial setup, create one additional temporary envelope:

- Generate the normal random DEK and recovery key.
- Create the normal password-wrapped DEK and recovery-wrapped DEK.
- Also wrap the raw recovery key with the same password-derived wrapping key, using a distinct AES-GCM AAD purpose such as `pending-recovery-key` bound to the account ID and envelope version.
- Store this extra envelope only while setup is pending. It contains no plaintext recovery material.
- The browser never stores the password or raw recovery key persistently.

After reload, the user signs in and re-enters their account password to unlock the pending setup. The app derives the wrapping key, opens the temporary pending-recovery envelope, reconstructs the same recovery code in memory, and re-displays it for the user to save and confirm. It must verify the DEK against planner data and server envelope read-back before showing the code.

This approach deliberately requires a password re-entry after reload. It does not weaken the normal device-key restore behavior after setup has been confirmed.

## Suggested server lifecycle fields

Extend the separate key-envelope row proposal with:

- `setup_status`: constrained values `pending` or `confirmed`.
- `pending_recovery_key_envelope`: nullable JSONB, present only while `setup_status = 'pending'`.

Suggested consistency constraint:

- Pending: temporary envelope must be present.
- Confirmed: temporary envelope must be NULL.

The existing `password_envelope` and `recovery_envelope` remain required. The pending envelope must never be accepted as a normal recovery envelope.

## State transitions

1. **No row → pending:** create all envelopes, store device key, insert pending row, read it back, verify planner decryption, then show recovery code.
2. **Pending → pending after reload:** require password re-entry, decrypt temporary envelope, reconstruct and re-display the same recovery code, then require the same character-position confirmation flow.
3. **Pending → confirmed:** after successful confirmation, atomically set status to confirmed and clear the temporary envelope. Read back the confirmed state before enabling sync.
4. **Confirmed → normal use:** future devices use the password envelope or the recovery envelope. No pending material remains.
5. **Failure:** remain locked; do not create a replacement DEK, overwrite a confirmed envelope, or enable sync.

## Security and implementation requirements

- Use a distinct AAD label for the temporary recovery-key envelope; do not reuse the DEK envelope AAD.
- Bind the temporary envelope to account ID and format version.
- Apply the same strict nonce, ciphertext, KDF-parameter, and envelope validation as other key envelopes.
- Reuse the password KDF parameters stored in the password envelope; never silently downgrade.
- Keep the temporary envelope short-lived and remove it only as part of a successful confirmed-state update.
- Confirmation must be server-backed and read back. A local boolean alone is insufficient.
- Use an atomic update/transaction so status cannot become confirmed while temporary envelope deletion fails, or vice versa.
- Handle two tabs and concurrent setup attempts with a unique user row and compare-and-set/transaction semantics.
- Do not allow a pending row to be overwritten by a second initialization attempt.
- Never log or put the recovery code, raw recovery key, password, or decrypted temporary material in telemetry, URLs, crash reports, or persistent browser storage.
- Explain that a pending setup can be resumed only if the user still knows the account password. Password reset alone cannot unlock the pending recovery material.
- A lost password during pending setup must remain a hard-stop state; do not silently replace the DEK.

## Alternatives considered

- **Store the recovery code in localStorage/IndexedDB:** rejected because persistent plaintext recovery material increases the impact of browser-profile compromise.
- **Regenerate the recovery key after reload:** rejected because the user may already have saved the old code, and replacing its envelope could silently invalidate that backup.
- **Proceed without recovery confirmation:** rejected because the user could lose the only recovery code while the server considers setup complete.
- **Leave setup permanently blocked after reload:** safe but unnecessarily poor UX; retain as the fallback if the proposed pending envelope cannot be implemented and reviewed safely.

## Required tests before implementation

- Reload after device-key storage but before envelope write.
- Reload after pending row write but before recovery code reveal.
- Reload after reveal but before confirmation; same recovery code must be reconstructed only after password re-entry.
- Wrong password must not reveal a code, alter envelopes, or enable sync.
- Confirmation write failure/read-back mismatch must leave setup pending.
- Confirmed transition must clear pending envelope atomically.
- Two tabs/concurrent setup attempts must not create or replace different DEKs.
- Account switching/sign-out must clear in-memory pending material and invalidate stale async operations.
- Cross-account AAD tests for the temporary envelope.
- Verify pending state cannot be used as an ordinary recovery envelope.

## Release status

This is a proposal, not an implemented feature. The current controller should continue to fail closed after reload until the design is implemented and tested. No Supabase SQL has been run.
