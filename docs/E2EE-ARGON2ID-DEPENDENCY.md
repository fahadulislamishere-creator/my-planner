# E2EE Argon2id provider decision

## Selected candidate

- Package: `hash-wasm`
- Exact version: `4.13.0`
- Algorithm: Argon2id, version 1.3 (RFC 9106)
- License: MIT
- Runtime: WebAssembly; package documents browser, Node.js and Web Worker support.
- Dependency footprint: package documents zero runtime dependencies.
- API used by this repository: `argon2id({ password, salt, parallelism, iterations, memorySize, hashLength, outputType: "binary" })`.

The adapter in `e2ee-argon2-provider.js` is intentionally narrow. It validates input bounds and returns only a 32-byte Uint8Array. The adapter does not choose or silently lower work factors.

## Why not argon2-browser

The package is older (1.18.0) and has a more involved Emscripten loading path. The repository's vendored loader embeds WASM bytes, but the Emscripten runtime separately defaults to resolving `argon2.wasm` unless those bytes are explicitly supplied through `Module.wasmBinary`. The helper and runtime are not automatically connected merely by loading both scripts. See `vendor/argon2-browser/README.md` for the source-level finding.

This makes the existing vendor unsuitable as an assumed drop-in browser runtime. It remains an audit candidate, not an approved fallback. Do not switch providers based only on age or package activity; compare exact runtime behavior, vectors, memory handling, and worker support first.

## Current repository policy

The E2EE crypto layer currently accepts only Argon2id v1.3 parameters within these hard bounds:

- Memory: 19,456–65,536 KiB
- Iterations: 2–10
- Parallelism: 1–4
- Output: 32 bytes
- Salt: 16 bytes for generated password envelopes

These are validation bounds, not a final recommendation for all devices. The final production profile must be selected from real-device benchmarks.

## Required before activation

1. Vendor the exact 4.13.0 browser runtime into the repository (including license and provenance) or provide an independently reviewed integrity-pinned self-hosting mechanism. Do not load a floating CDN version.
2. Verify the exact upstream source tag, package tarball integrity, build provenance, and license.
3. Run RFC 9106 Argon2id known-answer vectors against the actual browser runtime.
4. Benchmark on representative low-end Android devices and iPhones, including memory pressure and background-tab behavior.
5. Run Argon2id in a Web Worker so the planner UI remains responsive; verify cancellation and account-switch behavior.
6. Integrate the provider into the onboarding and session controllers.
7. Complete encrypted local/cloud/realtime integration, legacy migration, recovery, and two-account/two-device tests.

## Safety status

The provider adapter and CI integration are groundwork only. `index.html` does not load the provider and E2EE is not activated. No production data or Supabase schema was changed.
