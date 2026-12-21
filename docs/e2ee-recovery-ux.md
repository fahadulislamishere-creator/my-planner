# E2EE recovery UX specification

Status: branch-only UX design. No production integration and no real recovery secret is generated or displayed by the prototype.

## Design goals

- Make the consequence of losing both password access and recovery code unmistakable.
- Show the recovery code only after a DEK and both envelopes have been created successfully.
- Never store the printable recovery code in browser storage, cloud data, logs, analytics, or crash reports.
- Require the user to confirm they saved the code before enabling encrypted cloud sync.
- Keep recovery separate from ordinary sign-in so an account cannot silently create a new key over existing ciphertext.

## First-time setup flow

1. User signs in or creates an account.
2. App checks whether a key envelope already exists. If one exists, it must never initialize a replacement DEK automatically.
3. For a genuinely new E2EE account, generate a random DEK and recovery key locally.
4. Create password-wrapped and recovery-wrapped DEK envelopes locally.
5. Persist the non-extractable device key in IndexedDB.
6. Save both envelopes to the dedicated key-envelope table. Do not enable encrypted planner writes until the server confirms the envelope row was stored and read back successfully.
7. Display the recovery code once, with a clear warning to store it offline in a safe place. Offer copy and download actions, but never auto-download or auto-copy.
8. Ask the user to confirm they have saved it. Prefer a short verification challenge (for example, ask for selected characters) rather than a checkbox alone.
9. Only after verification, mark recovery setup as confirmed for this device/session and allow encrypted planner sync.
10. If the user closes the page before confirmation, keep the account locked from encrypted sync. The proposed safe resume path requires password re-entry to decrypt a temporary password-protected recovery-key envelope, then re-displays the same code for confirmation. Do not regenerate or rotate the recovery key automatically. See `e2ee-interrupted-setup-resume-proposal.md`.

## Recovery flow on a new device

1. User signs in with their normal account credentials.
2. App finds the existing envelope row and shows two explicit unlock choices: account password or recovery code.
3. Recovery path accepts the code, validates its format locally, and opens only the recovery envelope.
4. On success, import the recovered DEK as a non-extractable AES-GCM key, persist it in IndexedDB, and clear temporary byte buffers.
5. Verify that encrypted planner data can be decrypted before enabling writes.
6. Do not display the recovery code again after successful recovery.
7. Offer optional recovery-code rotation as a separate action. Rotation must create and verify the new envelope before replacing the old one.

## Failure and safety states

- Missing envelope row: show a support/diagnostic state; do not create a new key if encrypted data may exist.
- Invalid or wrong recovery code: show a generic failure without revealing whether the code or envelope was the cause.
- Decryption/authentication failure: remain locked and do not overwrite cloud or local data.
- Network unavailable during first-time envelope save: keep the setup incomplete; do not permit encrypted sync until a successful read-back.
- Existing plaintext account: show a separately planned migration flow. Never auto-enroll or encrypt/replace existing records as a side effect of login.
- Password reset without recovery key or trusted unlocked device: explain that encrypted data cannot be recovered by the service.

## Copy/download handling

- Copy and download are user-triggered only.
- Download a plain-text file only after explicit user action; explain that anyone who obtains it can decrypt the account's data.
- Revoke any generated object URL after use and avoid leaving the code in app state longer than needed.
- Clear the visible code when leaving the setup screen, signing out, switching accounts, or completing confirmation.
- Never put the code in a URL, clipboard automatically, telemetry, exception, or console output.

## Prototype acceptance criteria

- Clear distinction between password sign-in and E2EE unlock.
- Clear irreversible-loss warning before showing a recovery code.
- One-time reveal; no automatic storage or transmission.
- Explicit save confirmation with a verification challenge.
- Recovery form validates format and shows a generic error state.
- Prototype uses a conspicuously fake sample value and contains no Supabase calls, no real crypto, and no production data.

## Implementation gates

Before integrating this UX with real crypto:
- Review security and accessibility of the reveal/confirmation flow.
- Test clipboard/download cleanup on supported browsers and mobile devices.
- Define recovery confirmation persistence semantics and server envelope schema.
- Ensure sync is blocked until both envelope read-back and recovery confirmation complete.
- Add automated tests for interrupted setup, failed envelope writes, recovery failures, account switching, and recovery-key rotation.
- Obtain explicit approval before any production schema change, plaintext migration, or deployment.
