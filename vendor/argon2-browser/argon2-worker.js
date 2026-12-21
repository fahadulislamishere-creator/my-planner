/* Dedicated Argon2id worker. A caller terminates this worker to cancel a KDF. */
"use strict";

importScripts("argon2-wasm-loader.js", "lib/argon2.js");

self.onmessage = async function (event) {
  const message = event.data || {};
  if (message.type !== "derive" || message.id !== 1) return;
  const { password, salt, params } = message;
  try {
    if (typeof password !== "string" || !password.length ||
        !(salt instanceof Uint8Array) || salt.byteLength < 16 || salt.byteLength > 64 ||
        !params || !Number.isInteger(params.iterations) || params.iterations < 2 || params.iterations > 10 ||
        !Number.isInteger(params.memorySize) || params.memorySize < 19456 || params.memorySize > 65536 ||
        !Number.isInteger(params.parallelism) || params.parallelism < 1 || params.parallelism > 4 ||
        params.memorySize < 8 * params.parallelism || params.hashLength !== 32) {
      throw new Error("Invalid Argon2id worker request.");
    }
    const result = await self.argon2.hash({
      pass: password,
      salt,
      time: params.iterations,
      mem: params.memorySize,
      parallelism: params.parallelism,
      hashLen: params.hashLength,
      type: self.argon2.ArgonType.Argon2id
    });
    const output = new Uint8Array(result.hash);
    self.postMessage({ id: message.id, ok: true, output: output.buffer }, [output.buffer]);
  } catch (_) {
    self.postMessage({ id: message.id, ok: false, error: "Argon2id derivation failed." });
  }
};
