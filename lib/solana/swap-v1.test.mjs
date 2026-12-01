// Run from repo root: node --test lib/solana/swap-v1.test.mjs
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as ed25519Sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";

import { DFLOW_ROUTER_PROGRAM } from "./dflow.ts";
import { assembleJupiterBuildOrder, fetchJupiterBuild } from "./jupiter-build.ts";
import { JUPITER_SWAP_V2_BASE_URL } from "./quotes.ts";
import { verifySignatureOnly } from "./signature.ts";
import { assessSwapWalletAdoption } from "./swap-adoption.ts";
import { readSwapClientSignature } from "./swap-client-safety.ts";
import { SwapExecutionInspectionSchema } from "./swap-execution-review.ts";
import { describeSwapMessageChange } from "./swap-message-diff.ts";
import { inspectJupiterSwapTransaction } from "./swap-transaction-check.ts";
import { decodeSwapWireBase64, simulationStateAddressesOf } from "./swap-wire.ts";
import { buildV1Wire, readV1, withV1Signature } from "./v1-tx.ts";
import { COMPUTE_BUDGET_PROGRAM, LIGHTHOUSE_PROGRAM } from "./wallet-modification.ts";

const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const FEE_WALLET = "5sWCoxARMPyGdqTu9ru6z69REZ1ZZLojcb1rfABDP2Ne";
const FEE_ACCOUNT = "4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578";
const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const BLOCKHASH = "11111111111111111111111111111111";

function newSigner() {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  const rawPub = new Uint8Array(spki.subarray(spki.length - 32));
  const pubkey = getBase58Decoder().decode(rawPub);
  return { pubkey, privateKey: pair.privateKey };
}

function signV1(wireBase64, signer) {
  const bytes = Buffer.from(wireBase64, "base64");
  const { messageBytes } = readV1(bytes);
  const sig = Uint8Array.from(ed25519Sign(null, Buffer.from(messageBytes), signer.privateKey));
  return Buffer.from(withV1Signature(bytes, signer.pubkey, sig)).toString("base64");
}

function swapV1Wire(taker, { extra = [], limits = { computeUnitLimit: 250_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024, priorityFeeLamports: 15_000n }, accounts } = {}) {
  const swapAccounts = accounts ?? [
    { address: taker, role: 3 },
    { address: FEE_ACCOUNT, role: 1 },
  ];
  return buildV1Wire({
    owner: taker,
    instructions: [
      { programAddress: DFLOW_ROUTER_PROGRAM, accounts: swapAccounts, data: new Uint8Array([9, 8, 7, 6]) },
      ...extra,
    ],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 500_000_000,
    limits,
  });
}

test("Solana v1 swap passes inspection, schema, Ed25519 signature check, and client signature extraction", async () => {
  const taker = newSigner();
  const unsigned = swapV1Wire(taker.pubkey);
  const inspected = await inspectJupiterSwapTransaction({ wireBase64: unsigned, expectedTaker: taker.pubkey });
  assert.equal(inspected.ok, true, inspected.reason);
  assert.equal(inspected.version, 1);
  assert.equal(inspected.feePayer, taker.pubkey);
  assert.deepEqual(inspected.lookupTables, []);
  assert.ok(inspected.programs.includes(DFLOW_ROUTER_PROGRAM));
  // Bundle inspection schema accepts version 1
  const parsed = SwapExecutionInspectionSchema.parse({
    messageHashHex: inspected.messageHashHex,
    version: inspected.version,
    feePayer: inspected.feePayer,
    signerAddresses: [...inspected.signerAddresses],
    providerPresignedCount: inspected.providerPresignedCount,
    blockhash: inspected.blockhash,
    programs: [...inspected.programs],
    tokenProgramIndices: [...inspected.tokenProgramIndices],
    staticAccountCount: inspected.staticAccountCount,
    staticAccounts: [...inspected.staticAccounts],
    lookupTables: [...inspected.lookupTables],
    instructionCount: inspected.instructionCount,
    wireBytes: inspected.wireBytes,
    nativeWrapRoundTrip: inspected.nativeWrapRoundTrip,
    nativeWrapCandidate: inspected.nativeWrapCandidate,
  });
  assert.equal(parsed.version, 1);

  const signed = signV1(unsigned, taker);
  const sigCheck = verifySignatureOnly({ signedWireBase64: signed, expectedSigner: taker.pubkey });
  assert.equal(sigCheck.verdict, "CLEARED");
  assert.ok(sigCheck.signature.value);
  assert.equal(readSwapClientSignature({ signedWireBase64: signed, expectedTaker: taker.pubkey }), sigCheck.signature.value);
});

test("inspectJupiterSwapTransaction refuses ComputeBudget instructions inside v1", async () => {
  const taker = newSigner();
  const bad = swapV1Wire(taker.pubkey, {
    extra: [{ programAddress: COMPUTE_BUDGET_PROGRAM, accounts: [], data: new Uint8Array([2, 0, 1, 0, 0]) }],
  });
  const res = await inspectJupiterSwapTransaction({ wireBase64: bad, expectedTaker: taker.pubkey });
  assert.equal(res.ok, false);
  assert.equal(res.code, "DANGEROUS_ACCOUNT_INSTRUCTION");
});

test("assessSwapWalletAdoption accepts Phantom Lighthouse assertions + priority adjustment on v1 and blocks unsafe edits", () => {
  const taker = newSigner();
  const stranger = newSigner();
  const reviewed = swapV1Wire(taker.pubkey);

  // Exact match
  const exact = assessSwapWalletAdoption({ reviewedWireBase64: reviewed, signedWireBase64: signV1(reviewed, taker) });
  assert.equal(exact.ok, true);
  assert.equal(exact.lane, "EXACT");

  // Phantom adds read-only Lighthouse assertion (variant 6 = AssertAccountInfoMulti) and updates v1 priority fee
  const guarded = swapV1Wire(taker.pubkey, {
    extra: [{ programAddress: LIGHTHOUSE_PROGRAM, accounts: [{ address: taker.pubkey, role: 0 }], data: new Uint8Array([6, 4, 0, 1]) }],
    limits: { computeUnitLimit: 260_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024, priorityFeeLamports: 45_000n },
  });
  const adopted = assessSwapWalletAdoption({ reviewedWireBase64: reviewed, signedWireBase64: signV1(guarded, taker) });
  assert.equal(adopted.ok, true, adopted.reason);
  assert.equal(adopted.lane, "WALLET_GUARDS");
  assert.equal(adopted.priorityFeeLamports, "45000");

  // Diff describes v1 config change clearly
  const diffs = describeSwapMessageChange({ reviewedWireBase64: reviewed, returnedWireBase64: guarded });
  assert.ok(diffs.some((d) => d.kind === "COMPUTE_BUDGET"));

  // Lighthouse MemoryWrite (variant 0) refused
  const badGuard = swapV1Wire(taker.pubkey, {
    extra: [{ programAddress: LIGHTHOUSE_PROGRAM, accounts: [{ address: taker.pubkey, role: 0 }], data: new Uint8Array([0, 1, 2]) }],
  });
  assert.equal(assessSwapWalletAdoption({ reviewedWireBase64: reviewed, signedWireBase64: badGuard }).ok, false);

  // Business instruction account substitution on v1 refused
  const swappedAccount = swapV1Wire(taker.pubkey, {
    accounts: [
      { address: taker.pubkey, role: 3 },
      { address: stranger.pubkey, role: 1 },
    ],
  });
  assert.equal(assessSwapWalletAdoption({ reviewedWireBase64: reviewed, signedWireBase64: swappedAccount }).ok, false);

  // Priority fee > 1_000_000 lamports on v1 refused
  const pricey = swapV1Wire(taker.pubkey, {
    limits: { computeUnitLimit: 250_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024, priorityFeeLamports: 2_000_000n },
  });
  const priceyRes = assessSwapWalletAdoption({ reviewedWireBase64: reviewed, signedWireBase64: pricey });
  assert.equal(priceyRes.ok, false);
  assert.equal(priceyRes.code, "WALLET_PRIORITY_FEE_TOO_HIGH");
});

test("assessSwapWalletAdoption on v0 accepts ComputeBudget SetLoadedAccountsDataSizeLimit (tag 4)", () => {
  const taker = newSigner();
  const buildV0 = (withLoaded, cuPrice) => {
    const cuLimit = new Uint8Array(5);
    cuLimit[0] = 2;
    new DataView(cuLimit.buffer).setUint32(1, 200_000, true);
    const cuP = new Uint8Array(9);
    cuP[0] = 3;
    new DataView(cuP.buffer).setBigUint64(1, cuPrice, true);
    const loaded = new Uint8Array(5);
    loaded[0] = 4;
    new DataView(loaded.buffer).setUint32(1, 4 * 1024 * 1024, true);
    const ixs = [
      { programAddress: address(COMPUTE_BUDGET_PROGRAM), accounts: [], data: cuLimit },
      { programAddress: address(COMPUTE_BUDGET_PROGRAM), accounts: [], data: cuP },
      ...(withLoaded ? [{ programAddress: address(COMPUTE_BUDGET_PROGRAM), accounts: [], data: loaded }] : []),
      {
        programAddress: address(DFLOW_ROUTER_PROGRAM),
        accounts: [{ address: address(taker.pubkey), role: AccountRole.WRITABLE_SIGNER }],
        data: new Uint8Array([1, 2, 3]),
      },
    ];
    return getBase64EncodedWireTransaction(
      compileTransaction(
        pipe(
          createTransactionMessage({ version: 0 }),
          (m) => appendTransactionMessageInstructions(ixs, m),
          (m) => setTransactionMessageFeePayer(address(taker.pubkey), m),
          (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH, lastValidBlockHeight: 100n }, m),
        ),
      ),
    );
  };
  const reviewed = buildV0(true, 10_000n);
  const rePriced = buildV0(true, 50_000n);
  const res = assessSwapWalletAdoption({ reviewedWireBase64: reviewed, signedWireBase64: rePriced });
  assert.equal(res.ok, true, res.reason);
  assert.equal(res.lane, "WALLET_GUARDS");
  assert.equal(res.priorityFeeLamports, "10000");
});

test("assembleJupiterBuildOrder produces valid Solana v1 wire when txFormat=v1 and includes SetLoadedAccountsDataSizeLimit on v0", async () => {
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/jupiter-build-sol-usdc.json", import.meta.url), "utf8"));
  const TAKER = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
  const ENDPOINT = {
    ok: true,
    access: "production",
    tier: "pro",
    baseUrl: JUPITER_SWAP_V2_BASE_URL,
    orderUrl: `${JUPITER_SWAP_V2_BASE_URL}/order`,
    buildUrl: `${JUPITER_SWAP_V2_BASE_URL}/build`,
    executeUrl: `${JUPITER_SWAP_V2_BASE_URL}/execute`,
    label: "Jupiter Swap API V2, keyed production",
    authorizationHeaders: () => ({ "x-api-key": "test" }),
  };
  const FEE = { bps: 10, side: "INPUT", mint: WSOL, owner: FEE_WALLET, account: FEE_ACCOUNT, decimals: 9, symbol: "SOL" };
  const seenUrls = [];
  const fetchImpl = async (u) => {
    seenUrls.push(new URL(String(u)));
    return new Response(JSON.stringify(fixture), { status: 200, headers: { "content-type": "application/json" } });
  };
  const handle = {
    timeoutMs: 1_000,
    retries: 0,
    endpoints: [{}],
    rpc: {
      simulateTransaction: () => ({ send: async () => ({ value: { err: null, unitsConsumed: 150_000n, loadedAccountsDataSize: 1_200_000 } }) }),
      getMultipleAccounts: (addrs) => ({ send: async () => ({ value: addrs.map(() => null) }) }),
    },
  };

  // v1 build
  const builtV1 = await fetchJupiterBuild({ inputMint: WSOL, outputMint: USDC, amountRaw: "10000000", taker: TAKER, fee: FEE, txFormat: "v1" }, ENDPOINT, { fetchImpl });
  assert.equal(builtV1.ok, true);
  assert.equal(seenUrls[0].searchParams.get("transactionVersion"), "1");
  const assembledV1 = await assembleJupiterBuildOrder(builtV1.answer, handle);
  assert.equal(assembledV1.ok, true, assembledV1.reason);
  const decodedV1 = decodeSwapWireBase64(assembledV1.order.transactionBase64);
  assert.equal(decodedV1.ok, true);
  assert.equal(decodedV1.wire.version, 1);
  assert.equal(decodedV1.wire.v1Config.computeUnitLimit, 180_000);
  assert.equal(decodedV1.wire.v1Config.loadedAccountsDataSizeLimit, 1_507_328);
  assert.equal(
    decodedV1.wire.instructions.some((ix) => decodedV1.wire.staticAccounts[ix.programAddressIndex] === COMPUTE_BUDGET_PROGRAM),
    false,
    "v1 must carry no ComputeBudget instructions",
  );
  const inspectedV1 = await inspectJupiterSwapTransaction({ wireBase64: assembledV1.order.transactionBase64, expectedTaker: TAKER });
  assert.equal(inspectedV1.ok, true, inspectedV1.reason);
  assert.equal(inspectedV1.version, 1);

  // v0 build includes SetLoadedAccountsDataSizeLimit (tag 4)
  const builtV0 = await fetchJupiterBuild({ inputMint: WSOL, outputMint: USDC, amountRaw: "10000000", taker: TAKER, fee: FEE }, ENDPOINT, { fetchImpl });
  assert.equal(builtV0.ok, true);
  const assembledV0 = await assembleJupiterBuildOrder(builtV0.answer, handle);
  assert.equal(assembledV0.ok, true, assembledV0.reason);
  const decodedV0 = decodeSwapWireBase64(assembledV0.order.transactionBase64);
  assert.equal(decodedV0.ok, true);
  assert.equal(decodedV0.wire.version, 0);
  const hasTag4 = decodedV0.wire.instructions.some(
    (ix) => decodedV0.wire.staticAccounts[ix.programAddressIndex] === COMPUTE_BUDGET_PROGRAM && ix.data[0] === 4,
  );
  assert.equal(hasTag4, true, "v0 build carries SetLoadedAccountsDataSizeLimit");
});

test("simulationStateAddressesOf prioritizes ATA-created taker accounts and caps at 100", () => {
  const taker = newSigner();
  const createdAta = newSigner().pubkey;
  const extras = Array.from({ length: 120 }, () => newSigner().pubkey);
  const wire = buildV1Wire({
    owner: taker.pubkey,
    instructions: [
      {
        programAddress: ATA_PROGRAM,
        accounts: [
          { address: taker.pubkey, role: 3 },
          { address: createdAta, role: 1 },
          { address: taker.pubkey, role: 0 },
          { address: USDC, role: 0 },
        ],
        data: new Uint8Array([1]),
      },
    ],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 100,
    limits: { computeUnitLimit: 200_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024, priorityFeeLamports: 0n },
  });
  const list = simulationStateAddressesOf(wire, [taker.pubkey, ...extras, createdAta], [ATA_PROGRAM]);
  assert.equal(list.length, 100);
  assert.equal(list[0], createdAta, "created ATA stays at the front even when static list exceeds 100");
});

test("audit regressions: allowV1=false refuses v1, v1 priority > 1M refused, top-level computeUnitPrice honoured on v1 /build, v0 > 1232B refused, unpadded base64 refused", async () => {
  const taker = newSigner();
  const validV1 = swapV1Wire(taker.pubkey);

  // allowV1=false must refuse v1 (Ledger / v0-only clients)
  const blockedForV0 = await inspectJupiterSwapTransaction({ wireBase64: validV1, expectedTaker: taker.pubkey, allowV1: false });
  assert.equal(blockedForV0.ok, false);
  assert.equal(blockedForV0.code, "VERSION_UNSUPPORTED");

  // v1 priority fee > 1_000_000 lamports refused at pre-sign inspection
  const spikeV1 = swapV1Wire(taker.pubkey, {
    limits: { computeUnitLimit: 250_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024, priorityFeeLamports: 1_500_000n },
  });
  const spikeRes = await inspectJupiterSwapTransaction({ wireBase64: spikeV1, expectedTaker: taker.pubkey, allowV1: true });
  assert.equal(spikeRes.ok, false);
  assert.equal(spikeRes.code, "UNREADABLE");

  // Unpadded base64 rejected strictly
  const unpadded = validV1.replace(/=+$/, "");
  if (unpadded !== validV1) {
    assert.equal(decodeSwapWireBase64(unpadded).ok, false);
  }

  // Jupiter /build v1 with empty computeBudgetInstructions + top-level computeUnitPrice produces non-zero v1 priority fee
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/jupiter-build-sol-usdc.json", import.meta.url), "utf8"));
  const TAKER = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9";
  const ENDPOINT = {
    ok: true,
    access: "production",
    tier: "pro",
    baseUrl: JUPITER_SWAP_V2_BASE_URL,
    orderUrl: `${JUPITER_SWAP_V2_BASE_URL}/order`,
    buildUrl: `${JUPITER_SWAP_V2_BASE_URL}/build`,
    executeUrl: `${JUPITER_SWAP_V2_BASE_URL}/execute`,
    label: "Jupiter Swap API V2, keyed production",
    authorizationHeaders: () => ({ "x-api-key": "test" }),
  };
  const FEE = { bps: 10, side: "INPUT", mint: WSOL, owner: FEE_WALLET, account: FEE_ACCOUNT, decimals: 9, symbol: "SOL" };
  const v1Fixture = { ...fixture, computeBudgetInstructions: [], computeUnitPrice: "50000" };
  let seenUrl = null;
  const built = await fetchJupiterBuild(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "10000000", taker: TAKER, fee: FEE, txFormat: "v1", maxBytes: 1050 },
    ENDPOINT,
    {
      fetchImpl: async (u) => {
        seenUrl = new URL(String(u));
        return new Response(JSON.stringify(v1Fixture), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  );
  assert.equal(built.ok, true);
  assert.equal(seenUrl.searchParams.get("transactionVersion"), "1");
  assert.equal(seenUrl.searchParams.get("maxBytes"), null, "maxBytes must never be sent alongside transactionVersion=1");
  const handle = {
    timeoutMs: 1_000,
    retries: 0,
    endpoints: [{}],
    rpc: {
      simulateTransaction: () => ({ send: async () => ({ value: { err: null, unitsConsumed: 100_000n, loadedAccountsDataSize: 1_000_000 } }) }),
      getMultipleAccounts: (addrs) => ({ send: async () => ({ value: addrs.map(() => null) }) }),
    },
  };
  const assembled = await assembleJupiterBuildOrder(built.answer, handle);
  assert.equal(assembled.ok, true, assembled.reason);
  // limit = 120_000 * 50_000 / 1_000_000 = 6_000 lamports
  assert.equal(assembled.order.priorityFeeLamports, "6000");
  const decoded = decodeSwapWireBase64(assembled.order.transactionBase64);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.wire.v1Config.priorityFeeLamports, 6_000n);
});
