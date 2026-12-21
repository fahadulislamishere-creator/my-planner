# Argon2 browser runtime audit — batch 1

## Scope

This is a source-level audit of the already-vendored `argon2-browser 1.18.0`
candidate. It does not select it for production use and does not activate E2EE.

## Findings

1. The vendor directory retains an MIT license and records upstream source,
   Emscripten runtime, and WASM blob identifiers in its README.
2. `argon2-wasm-loader.js` embeds base64 WASM and exposes
   `loadArgon2WasmBinary()`, which decodes those bytes.
3. The same loader exposes `loadArgon2WasmModule()`, which dynamically imports
   `dist/argon2.js`.
4. The Emscripten runtime checks `Module.wasmBinary`. If it is absent, it
   resolves the default `argon2.wasm` path and attempts a network/file read.
5. No proof was found in the inspected loader/runtime pair that the embedded
   bytes are automatically assigned to `Module.wasmBinary` before the runtime
   initializes. Therefore the README's previous claim that the bytes were
   supplied directly and no remote WASM request could occur was too strong.
6. The vendored runtime's local zeroization patch is best-effort. It cannot
   guarantee erasure of all copies held by JavaScript engines, Emscripten,
   browser internals, or garbage-collected memory.
7. The selected `hash-wasm 4.13.0` provider adapter expects a different API.
   No compatibility between these implementations is assumed.

## Required browser proof before either runtime is integrated

- Load the runtime in an isolated browser page and capture all network requests.
- Assert the embedded WASM bytes are passed to Emscripten before initialization.
- Fail the test if an unexpected `argon2.wasm` fetch or any CDN request occurs.
- Verify Argon2id v1.3 with at least one independently sourced known-answer vector
  and a second vector with a different salt/password.
- Verify output encoding and exact 32-byte provider contract.
- Exercise password-envelope creation/opening and wrong-password rejection.
- Run in a dedicated Worker; verify UI responsiveness, worker error propagation,
  cancellation, and stale-result suppression after account switch/lock.
- Verify the license and immutable source/binary provenance independently.
- Benchmark on physical low-end Android and iOS devices before selecting work
  factors. Desktop Chromium CI is not a substitute for those measurements.

## Decision

Keep `hash-wasm 4.13.0` as the current adapter candidate, but do not activate it
until its exact browser bundle is self-hosted, integrity-pinned, and tested.
Keep `argon2-browser 1.18.0` as an unapproved alternative until the browser
loading and compatibility checks above pass. No provider switch is made here.

## Safety boundary

No `index.html`, planner data, Supabase schema, authentication configuration,
production database, `main` branch, or live deployment was changed.
