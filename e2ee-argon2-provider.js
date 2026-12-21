/* My Planner Argon2id provider adapter.
 * Expects the pinned hash-wasm 4.13.0 browser bundle to expose hashwasm.argon2id.
 * The application must self-host and integrity-pin that bundle before activation.
 */
(function (root) {
  "use strict";

  const VERSION = "4.13.0";

  function createProvider(library) {
    const api = library || root.hashwasm;
    if (!api || typeof api.argon2id !== "function") {
      throw new Error("Pinned hash-wasm Argon2id runtime is unavailable.");
    }

    return async function deriveArgon2id(password, salt, params) {
      if (typeof password !== "string" || !password.length) {
        throw new Error("A non-empty password is required.");
      }
      if (!(salt instanceof Uint8Array) || salt.byteLength < 16 || salt.byteLength > 64) {
        throw new Error("Argon2id salt must be between 16 and 64 bytes.");
      }
      if (!params || !Number.isInteger(params.iterations) ||
          params.iterations < 2 || params.iterations > 10 ||
          !Number.isInteger(params.memorySize) ||
          params.memorySize < 19456 || params.memorySize > 65536 ||
          !Number.isInteger(params.parallelism) ||
          params.parallelism < 1 || params.parallelism > 4 ||
          params.memorySize < 8 * params.parallelism ||
          params.hashLength !== 32) {
        throw new Error("Unsupported Argon2id work parameters.");
      }

      const output = await api.argon2id({
        password,
        salt,
        parallelism: params.parallelism,
        iterations: params.iterations,
        memorySize: params.memorySize,
        hashLength: params.hashLength,
        outputType: "binary"
      });
      if (!(output instanceof Uint8Array) || output.byteLength !== 32) {
        throw new Error("Argon2id runtime returned an invalid key.");
      }
      return new Uint8Array(output);
    };
  }

  root.MyPlannerArgon2Provider = Object.freeze({
    version: VERSION,
    createProvider
  });
})(typeof window !== "undefined" ? window : globalThis);
