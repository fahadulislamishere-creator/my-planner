/* My Planner adapter for the locally vendored argon2-browser runtime. */
(function (root) {
  "use strict";
  const ARGON2ID = 2;

  async function derive(password, salt, params) {
    if (typeof password !== "string" || !password.length) throw new Error("Password is required.");
    if (!(salt instanceof Uint8Array) || salt.byteLength < 16 || salt.byteLength > 64) {
      throw new Error("Invalid Argon2id salt.");
    }
    if (!params || !Number.isInteger(params.iterations) ||
        !Number.isInteger(params.memorySize) || !Number.isInteger(params.parallelism) ||
        params.hashLength !== 32) {
      throw new Error("Invalid Argon2id parameters.");
    }
    if (!root.argon2 || typeof root.argon2.hash !== "function" ||
        root.argon2.ArgonType.Argon2id !== ARGON2ID) {
      throw new Error("The local Argon2id runtime is unavailable.");
    }
    const result = await root.argon2.hash({
      pass: password,
      salt: new Uint8Array(salt),
      time: params.iterations,
      mem: params.memorySize,
      parallelism: params.parallelism,
      hashLen: params.hashLength,
      type: ARGON2ID
    });
    if (!result || !(result.hash instanceof Uint8Array) || result.hash.byteLength !== 32) {
      throw new Error("Argon2id runtime returned an invalid result.");
    }
    return result.hash;
  }

  root.MyPlannerArgon2id = Object.freeze({ derive });
})(window);
