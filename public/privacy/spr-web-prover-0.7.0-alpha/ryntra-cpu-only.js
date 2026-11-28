/*
 * Ryntra: the prover's worker proves on the CPU only. Its runtime starts WebGPU whenever the worker sees
 * `navigator.gpu`, and on the probe's machine a 1x2 proof took 86 s that way against 2.1 s on one CPU thread
 * (docs/research/ryntra-private-2026-11-27/PROVER.md). Runs before the prover's worker reads `navigator`.
 */
const proto = Object.getPrototypeOf(globalThis.navigator ?? {});
if (proto && 'gpu' in proto) delete proto.gpu;
