/**
 * The price no longer waits for the risk verdict; the Review still does. On the server: the prepare line
 * judges the trade's risk before it makes the signable bundle, and the step that makes the bundle refuses to run
 * without the verdict. (The golden scenario «order: with the token's facts still on their way…» shows the same line
 * end to end with a silent gateway: the Review waits its own time and carries the verdict.)
 */

import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/* The swap steps import the app's modules by their `@/` alias; resolve it the way the core's own test does. */
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = pathResolve(specifier.slice(2));
      for (const ext of ["", ".ts", ".tsx", ".js", "/index.ts"]) if (existsSync(base + ext)) return nextResolve(pathToFileURL(base + ext).href, context);
    }
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && context.parentURL) {
        const base = fileURLToPath(new URL(specifier, context.parentURL));
        for (const ext of [".ts", ".tsx", ".js", "/index.ts"]) if (existsSync(base + ext)) return nextResolve(pathToFileURL(base + ext).href, context);
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("node:") && specifier.includes("/") && !/\.[cm]?js$/.test(specifier)) {
        return nextResolve(`${specifier}.js`, context);
      }
      throw error;
    }
  },
});

import assert from "node:assert/strict";
import test from "node:test";

const { SOLANA_SWAP_PREPARE } = await import("./prepare.ts");
const { SOLANA_SWAP_REVIEW_GUARD } = await import("./guard.ts");

const names = SOLANA_SWAP_PREPARE.steps.map((step) => step.name);

test("the prepare line judges the trade's risk before it makes the signable bundle", () => {
  assert.ok(names.includes("trade-risk"));
  assert.ok(names.indexOf("risk-facts-ask") < names.indexOf("trade-risk"));
  assert.ok(names.indexOf("trade-risk") < names.indexOf("review-proof"), "the verdict before the bundle");
  assert.ok(names.indexOf("review-proof") < names.indexOf("owner-lock-reserve"));
});

test("no signable bundle is made before the risk verdict over the trade stands", () => {
  const reviewProof = SOLANA_SWAP_REVIEW_GUARD.find((step) => step.name === "review-proof");
  /* Everything the step reads before the bundle, but no verdict over the trade. */
  const context = { order: {}, inspection: {}, simulation: {}, verdict: {}, intent: {}, issuerKey: {}, risk: null, review: null, bundle: null, proof: null, preSign: null };
  assert.throws(() => reviewProof.run(context), /before its risk verdict was ready/);
  assert.equal(context.bundle, null);
  assert.equal(context.proof, null);
  assert.equal(context.preSign, null);
});
