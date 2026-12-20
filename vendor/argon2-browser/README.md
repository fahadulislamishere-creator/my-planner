# Vendored Argon2 browser implementation

- Package: argon2-browser 1.18.0
- Upstream: https://github.com/antelle/argon2-browser
- Upstream repository ref used: master at time of vendoring (source blob 98d3fb0966cf6a3a4e8fac0efb8b2eb8b334cdae)
- Emscripten runtime blob: be40552ae3f93473e939df9e9ce2b3be97acf28b
- Argon2 WASM blob: fdf06c88e439005d00e7b2df5ef240d235e44526
- License: MIT; see LICENSE.

The WASM binary is embedded in argon2-wasm-loader.js and supplied to the
Emscripten runtime directly. No runtime CDN or remote WASM request is used.

Local patch: the JS wrapper best-effort zeroizes password, salt, and temporary
WASM heap buffers before freeing them. Re-run the real-browser known-answer
and envelope tests whenever this vendor code changes.
The adapter explicitly selects Argon2id (type 2). Keep the upstream license
with all redistributed source and binary assets.
