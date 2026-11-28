// An agent's signer refuses a transaction message of version 1 (SIMD-0385).
//
// Every rule an agent's key signs by — the mandate's trade (`lib/mandate/signer.server.ts`), the care
// (`lib/care/signer.server.ts`), the autopay (`lib/autopay/signer.server.ts`), the DLMM Pro care (`./care-rules.server.ts`)
// and the DLMM Pro keeper (`./range.server.ts`) — reads the message through web3.js's `VersionedMessage.deserialize` and
// bounds the network fee the agent pays by the message's Compute Budget instructions. A message of version 1 carries no
// such instruction: its compute-unit limit and its priority fee — lamports, the whole of it — sit in the message's own
// config, which none of the rules reads. Up to web3.js 1.98.4 `deserialize` threw on version 1; from 1.99.0
// it returns a `MessageV1` that `TransactionMessage.decompile` reads like any other. So
// each rule refuses any version but legacy and 0 first (`lib/solana/signed-version.ts`), whatever web3.js is installed.
// Each rule's own test holds it on a message that rule passes; this one holds it on the rehearsal's own bytes.
import assert from "node:assert/strict";
import test from "node:test";

import { VersionedMessage, VersionedTransaction } from "@solana/web3.js";

import { asVersionOne, refusedAsVersionOne } from "../../../solana/fixtures/v1-message.mjs";
import { readFixture } from "./fixture-kit.mjs";

const { careRefusalOf } = await import("./care-rules.server.ts");
const { MESSAGE_VERSION_REFUSAL, messageVersionRefusal } = await import("../../../solana/signed-version.ts");

const fixture = readFixture(new URL("./fixtures/earn-rehearsal.json.gz", import.meta.url));
const { who, addresses } = fixture;
const care = { agent: who.agent, owner: who.person, pool: addresses.pool, nftMint: addresses.personPosition };
const fees = () => VersionedTransaction.deserialize(Buffer.from(fixture.wires.agentCollectsFees, "base64")).message.serialize();

test("the DLMM Pro care's agent signs the rehearsal's version-0 message", () => {
  assert.equal(careRefusalOf(fees(), care), null);
});

test("the same message as version 1, with a priority fee of one SOL in its config, is refused for its version", () => {
  const v1 = asVersionOne(fees(), { priorityFeeLamports: 1_000_000_000n, computeUnitLimit: 200_000 });
  assert.equal(v1[0], 0x81);
  /* What web3.js makes of it is the installed version's business; what the rule says is ours. */
  let read = null;
  try {
    read = VersionedMessage.deserialize(v1);
  } catch {
    /* 1.98.4 and before: not a message it reads */
  }
  if (read) assert.equal(read.transactionConfig?.priorityFee, 1_000_000_000, "the encoding is the one web3.js reads");
  const said = careRefusalOf(v1, care);
  assert.ok(refusedAsVersionOne(said, MESSAGE_VERSION_REFUSAL), said ?? "signed");
});

test("legacy and version 0 pass the version check; anything else is refused", () => {
  assert.equal(messageVersionRefusal({ version: "legacy" }), null);
  assert.equal(messageVersionRefusal({ version: 0 }), null);
  for (const version of [1, 2, 127, "0", null, undefined]) assert.equal(messageVersionRefusal({ version }), MESSAGE_VERSION_REFUSAL, String(version));
});

test("the v1 tests run on the web3.js that reads v1: the pin is 1.99 and, installed as pinned, it reads a v1 message", async (t) => {
  // Without this, rolling web3.js back to 1.98 would leave every v1 test above green while none of them reached the
  // version refusal: on 1.98 a v1 message is only «not a transaction message» (`refusedAsVersionOne`).
  const { readFileSync } = await import("node:fs");
  const { createRequire } = await import("node:module");
  const { readsVersionOne } = await import("../../../solana/fixtures/v1-message.mjs");
  const pinned = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8")).dependencies["@solana/web3.js"];
  assert.match(pinned, /^1\.(99|1\d\d)\./, "web3.js is pinned at a version that reads v1 — the signers' version check is what bounds it");
  const installed = createRequire(import.meta.url)("@solana/web3.js/package.json").version;
  if (installed !== pinned) return t.skip(`node_modules holds web3.js ${installed}, the manifest pins ${pinned}: reinstall to run this`);
  assert.equal(readsVersionOne(), true, "the installed web3.js reads a v1 message");
});
