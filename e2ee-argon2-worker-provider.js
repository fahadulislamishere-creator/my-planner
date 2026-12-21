/* Optional Worker-backed adapter for the vendored argon2-browser runtime.
 * AbortSignal cancellation terminates the dedicated worker; JS/WASM zeroization remains best-effort.
 */
(function (root) {
  "use strict";

  function createWorkerProvider(workerUrl, options) {
    if (typeof workerUrl !== "string" || !workerUrl) throw new Error("A local Argon2 worker URL is required.");
    const WorkerCtor = (options && options.Worker) || root.Worker;
    if (typeof WorkerCtor !== "function") throw new Error("Web Workers are unavailable.");
    const resolvedWorkerUrl = new URL(workerUrl, root.location && root.location.href);
    if (root.location && root.location.origin && resolvedWorkerUrl.origin !== root.location.origin) {
      throw new Error("The Argon2 Worker must be served from the same origin.");
    }

    return function deriveArgon2idInWorker(password, salt, params, signal) {
      if (typeof password !== "string" || !password.length) return Promise.reject(new Error("A non-empty password is required."));
      if (!(salt instanceof Uint8Array) || salt.byteLength < 16 || salt.byteLength > 64) return Promise.reject(new Error("Argon2id salt must be between 16 and 64 bytes."));
      if (!params || !Number.isInteger(params.iterations) || params.iterations < 2 || params.iterations > 10 ||
          !Number.isInteger(params.memorySize) || params.memorySize < 19456 || params.memorySize > 65536 ||
          !Number.isInteger(params.parallelism) || params.parallelism < 1 || params.parallelism > 4 ||
          params.memorySize < 8 * params.parallelism || params.hashLength !== 32) {
        return Promise.reject(new Error("Unsupported Argon2id work parameters."));
      }
      if (signal && signal.aborted) {
        const error = new Error("Argon2id derivation was cancelled.");
        error.name = "AbortError";
        return Promise.reject(error);
      }

      return new Promise((resolve, reject) => {
        const worker = new WorkerCtor(resolvedWorkerUrl.href);
        let settled = false;
        const cleanup = () => {
          worker.terminate();
          if (signal) signal.removeEventListener("abort", onAbort);
        };
        const finish = (callback, value) => {
          if (settled) return;
          settled = true;
          cleanup();
          callback(value);
        };
        const onAbort = () => {
          const error = new Error("Argon2id derivation was cancelled.");
          error.name = "AbortError";
          finish(reject, error);
        };
        worker.onmessage = event => {
          const data = event.data || {};
          if (data.id !== 1) return;
          if (!data.ok || !(data.output instanceof ArrayBuffer) || data.output.byteLength !== 32) {
            finish(reject, new Error("Argon2id worker returned an invalid result."));
            return;
          }
          finish(resolve, new Uint8Array(data.output));
        };
        worker.onerror = () => finish(reject, new Error("Argon2id worker failed."));
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        worker.postMessage({ type: "derive", id: 1, password, salt: new Uint8Array(salt), params });
      });
    };
  }

  root.MyPlannerArgon2WorkerProvider = Object.freeze({ createWorkerProvider });
})(typeof window !== "undefined" ? window : globalThis);
