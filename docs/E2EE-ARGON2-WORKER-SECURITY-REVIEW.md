# Argon2 browser Worker validation and security review

## What this batch verifies

- The vendored Emscripten runtime initializes in Chromium from the embedded WASM bytes.
- The worker path uses the same embedded payload and does not request a separate `argon2.wasm` file.
- The worker-backed adapter derives a 32-byte Argon2id result that matches the pinned `hash-wasm@4.13.0` result for identical inputs and parameters.
- Aborting a derivation rejects with `AbortError` and terminates the dedicated Worker.
- KDF work runs off the document's main thread.

## Worker lifecycle and cancellation

The adapter creates one dedicated Worker per derivation and terminates it on success, failure, or AbortSignal cancellation. This avoids retaining a long-lived worker with password-related state. Termination is the cancellation boundary: Argon2's synchronous WASM computation cannot cooperatively process a cancel message while it is executing. Browser termination stops the worker execution context, but cannot prove physical erasure of every engine or OS memory copy.

## Security observations

- Passwords and salts are sent only to the dedicated same-origin Worker; they are not written to storage or logged by this code.
- Worker messages contain a fixed request identifier and validate Argon2id parameters and output length.
- The provider rejects cross-origin Worker URLs. Password-bearing work is intended for a self-hosted same-origin worker.
- The output key is transferred back as an ArrayBuffer; the worker's WASM implementation performs best-effort clearing of temporary password, salt, hash, encoded, secret, and associated-data buffers before freeing them.
- Zeroization is best-effort only. JavaScript strings are immutable, browser/engine copies may remain, and Worker termination is not a cryptographic memory-erasure guarantee.
- Worker script and runtime assets must be self-hosted from the same trusted origin with deployment integrity controls. Do not load them from a CDN.
- The session controller now forwards an optional AbortSignal through password-envelope KDF calls and aborts active derivation on lock, sign-out, or a new account operation. The worker adapter remains isolated groundwork: it is not wired into `index.html`, account onboarding, or the active E2EE provider selection.

## Performance evidence and limitations

The Chromium CI test records the duration of one representative 19 MiB / 2-iteration / 1-lane derivation. This is a desktop CI smoke measurement, not a mobile performance qualification. Final KDF parameters must not be selected from this measurement. Benchmark on representative low-end Android and iOS devices, measuring median and high-percentile latency, peak memory, tab suspension, thermal effects, and battery impact.

## Remaining release gates

- Repeat benchmark on real low-end Android and iOS devices (cannot be replaced by desktop CI timing).
- Review vendor provenance, source-to-binary reproducibility, license and supply-chain pinning.
- Session-level tests cover lock/sign-out cancellation, account-switch cancellation, stale completion rejection, invalid account requests not cancelling valid KDF work, and full-document `pagehide` cancellation/disposal. SPA route changes must call the session controller's `lock()` from the app's navigation guard; the E2EE controller is still not wired into `index.html`.
- Perform independent cryptographic and application security review.
- Do not enable E2EE or select this vendor as production provider based only on this batch.
