# Vendored Argon2 browser implementation

- Package: argon2-browser 1.18.0
- Upstream: https://github.com/antelle/argon2-browser
- Upstream repository ref used: master at time of vendoring (source blob 98d3fb0966cf6a3a4e8fac0efb8b2eb8b334cdae)
- Emscripten runtime blob: be40552ae3f93473e939df9e9ce2b3be97acf28b
- Argon2 WASM blob: fdf06c88e439005d00e7b2df5ef240d235e44526
- License: MIT; see LICENSE.

## Important loading detail

`argon2-wasm-loader.js` embeds the WASM bytes and exposes them through
`loadArgon2WasmBinary()`. The Emscripten runtime in `dist/argon2.js`
does not automatically call that helper: it initializes from
`Module.wasmBinary` when supplied, otherwise it resolves `argon2.wasm`
relative to the runtime script and attempts a fetch/read.

Therefore, loading the helper and importing `dist/argon2.js` alone does
**not** prove that the embedded bytes are used or that no external WASM
request occurs. Any future integration must explicitly pass the embedded
bytes as `Module.wasmBinary` before runtime initialization, or use a
separately verified loading path. Add a browser network assertion that
fails if an unexpected `argon2.wasm` request occurs.

## Memory-handling note

The vendored runtime contains a local best-effort zeroization patch for
password, salt, and temporary WASM heap buffers before freeing them.
This is not a guarantee that every copy made by JavaScript, Emscripten,
the browser, or the engine is erased. Re-run browser known-answer,
envelope, and memory-lifecycle tests whenever this vendor code changes.

The implementation supports selecting Argon2id (type 2). Keep the upstream
license with all redistributed source and binary assets. This vendor is
an audit candidate only; it is not the selected production provider.
