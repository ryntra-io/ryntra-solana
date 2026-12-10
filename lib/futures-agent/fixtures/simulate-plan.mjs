// The futures agent's entry from the day's plan, on mainnet as it stands, simulated — nothing is signed for the chain
// or sent. The agent's own pass (`runOne`) runs whole: the plan picks the entry, the price check reads CoinGecko's
// price, Phoenix's SDK builds the order with the plan's stop and target, the agent's bounds read the bytes, and the
// chain simulates them. Only two things stand in:
// - the person's enable (her smart account, its vault on Phoenix, the delegate to the agent) — it does not exist for a
//   throwaway agent, so its instructions ride in the same simulated transaction ahead of the agent's, as record.mjs does;
// - `send` — it keeps the agent's bytes and returns no signature to the chain: nothing leaves this machine.
// The agent's key is a fresh throwaway key made here; the person is any mainnet wallet holding $25 of USDC and some SOL, only as the
// simulated person (her signature is simulated). Prints what was built: the side, the size, the stop and target, the
// price check's numbers, the programs called, who pays, the fee and the units.
//
// Run from a checkout: `PERSON=<a mainnet wallet with $25 of USDC and some SOL> node --import ./scripts/portfolio/server-hooks.mjs lib/futures-agent/fixtures/simulate-plan.mjs`

import { generateKeyPairSync, sign } from "node:crypto";

import web3 from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";

import { createMemoryGuardStore } from "../../guard/store.ts";
import { agentJournal } from "../../mandate/tick.server.ts";
import { createSmartAccountInstruction, ownerExecuteInstruction, readProgramConfig, ssaAddress } from "../../mandate/ssa.ts";
import { lockSwapInstruction } from "../../phoenix/delegate.ts";
import { buildV1Wire, kitInstruction, readV1 } from "../../solana/v1-tx.ts";
import { futuresAccountsOf } from "../accounts.ts";
import { delegateInstruction } from "../policy.ts";
import { chainPort, phoenixPort } from "../ports.server.ts";
import { newRecord, readRecord, recordKey } from "../record.ts";
import { runOne } from "../run.server.ts";

const { Connection, PublicKey, SystemProgram, TransactionInstruction } = web3;
const RPC = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com";
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const PHOENIX_USD = new PublicKey("PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A");
const MARGIN = 25_000_000n;
const RISK_USD = 3;
const GAP_PERCENT = 1;

if (!process.env.PERSON) throw new Error("PERSON: a mainnet wallet with USDC and SOL to stand in for the person in the simulation.");
const HUMAN = new PublicKey(process.env.PERSON);
const ENV = { RYNTRA_AGENT_MANDATE: "mainnet", RYNTRA_PHOENIX_BUILDER: process.env.RYNTRA_PHOENIX_BUILDER ?? "AAsopcXAB2WzeaTtCfuPS7nanGod8EefReaeVQCSopyN" };

/* A throwaway agent key, here only: it signs nothing that goes anywhere. */
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const AGENT = new PublicKey(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const key = { mode: "env", keyRef: null, sign: async (message) => new Uint8Array(sign(null, Buffer.from(message), privateKey)) };

const rpc = async (method, params) => (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json());
const configInfo = (await rpc("getAccountInfo", [ssaAddress.programConfig().toBase58(), { encoding: "base64" }])).result.value;
const config = readProgramConfig(Uint8Array.from(Buffer.from(configInfo.data[0], "base64")));
const settings = ssaAddress.settings(config.smartAccountIndex + 1n);
const accounts = futuresAccountsOf(settings, HUMAN, 1n, 60);
const vault = accounts.vault.toBase58();

const phoenix = phoenixPort(ENV);
const market = await phoenix.market("SOL");
if (!market) throw new Error("Phoenix did not answer the SOL market.");
const mark = market.markUsd;

/* CoinGecko's price of SOL, as the agent's price check reads it (the public endpoint here; the site reads its key's). */
const gecko = await (await fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_last_updated_at=true")).json();
const reference = { priceUsd: gecko.solana.usd, at: gecko.solana.last_updated_at * 1000, source: "coingecko.price" };

/* The day's plan for SOL: the brief's shape, around the mark now — a long with its zone, stop and target. */
const plan = { side: "long", entry: { low: mark * 0.997, high: mark * 1.003, mid: mark }, stop: mark * 0.97, target: mark * 1.06 };
const round = { computedAt: Date.now() - 60_000, candidates: [{ symbol: "SOL", plan }] };

/* Her enable, in the simulation only: the smart account, Phoenix's registration, the margin in, the delegate to the agent. */
const register = await phoenix.buildRegister(HUMAN.toBase58(), vault);
const apiIx = (ix) => new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(ix.data) });
const deposit = await phoenix.deposit(vault, MARGIN);
const setup = [
  createSmartAccountInstruction({ creator: HUMAN, treasury: config.treasury, settings }),
  ...register.instructions.map(apiIx),
  createAssociatedTokenAccountIdempotentInstruction(HUMAN, accounts.vaultUsdc, accounts.vault, USDC),
  createAssociatedTokenAccountIdempotentInstruction(HUMAN, accounts.vaultPhoenixUsd, accounts.vault, PHOENIX_USD),
  createTransferCheckedInstruction(accounts.humanUsdc, USDC, accounts.vaultUsdc, HUMAN, MARGIN, 6),
  await phoenix.createConditional(vault, HUMAN.toBase58()),
  ownerExecuteInstruction({ settings, signer: HUMAN, accountIndex: 60, instructions: [deposit[1], deposit[2], lockSwapInstruction(vault), delegateInstruction(accounts, AGENT)] }),
  SystemProgram.transfer({ fromPubkey: HUMAN, toPubkey: AGENT, lamports: 20_000_000 }),
];

const real = chainPort(new Connection(RPC, "confirmed"));
const kept = [];
let simulated = null;
const chain = {
  ...real,
  /* The agent's bytes after her enable, in one simulated transaction: the agent's own instructions as it built them. */
  async simulate(wireBase64) {
    const agentTx = readV1(Buffer.from(wireBase64, "base64"));
    const agentIxs = agentTx.view.instructions.map((ix) => new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })), data: ix.data }));
    const blockhash = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])).result.value;
    const wire = buildV1Wire({ owner: HUMAN.toBase58(), instructions: [...setup, ...agentIxs].map(kitInstruction), blockhash: blockhash.blockhash, lastValidBlockHeight: blockhash.lastValidBlockHeight, limits: { computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024, priorityFeeLamports: 0n } });
    const value = (await rpc("simulateTransaction", [wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { addresses: [accounts.trader.toBase58()], encoding: "base64" } }])).result.value;
    simulated = { err: value.err ?? null, units: value.unitsConsumed ?? null, loaded: value.loadedAccountsDataSize ?? null, logs: value.logs ?? [], agentWire: wireBase64 };
    return simulated;
  },
  /* Never to the chain. */
  async send(bytes) {
    kept.push(bytes);
    return "1111111111111111111111111111111111111111111111111111111111111111";
  },
  confirm: async () => "unknown",
  status: async () => "unknown",
};

const terms = { human: HUMAN, agent: AGENT, symbol: "SOL", marginMicro: MARGIN, leverage: 5, stopPercent: 5, takePercent: 10, side: "auto", expiresAt: BigInt(Math.floor(Date.now() / 1000) + 86_400) };
const store = createMemoryGuardStore();
const record = { ...newRecord({ terms, ...accounts }, Date.now() - 60_000), plan: { on: true, riskUsd: RISK_USD, gapPercent: GAP_PERCENT } };
const book = recordKey("mainnet", HUMAN.toBase58(), accounts.policy.toBase58());
await store.collection("agentMandates").set(book, record);

const trader = { delegate: "agent", swapLocked: true, collateralMicro: MARGIN, positionLots: 0n, entryUsd: null, conditionals: 0, conditionalIndexes: [], freeMicro: MARGIN };
const line = await runOne(record, {
  env: ENV,
  now: () => Date.now(),
  chain,
  phoenix,
  store,
  key,
  journal: agentJournal(() => store, () => undefined),
  live: async () => ({ trader, market, vaultUsdcMicro: 0n, traderThere: true }),
  plans: async () => round,
  reference: async () => reference,
});

const after = readRecord(await store.collection("agentMandates").get(book));
const decision = after.decisions?.at(-1) ?? null;
const agentView = simulated ? readV1(Buffer.from(simulated.agentWire, "base64")).view : null;
const fee = agentView ? (await rpc("getFeeForMessage", [Buffer.from(readV1(Buffer.from(simulated.agentWire, "base64")).messageBytes).toString("base64"), { commitment: "confirmed" }])).result?.value ?? null : null;
const opened = after.opened ? JSON.parse(JSON.stringify(after.opened, (k, v) => (typeof v === "bigint" ? v.toString() : v))) : null;
console.log(
  JSON.stringify(
    {
      line,
      mark,
      coingecko: reference,
      plan,
      decision,
      opened,
      agent: AGENT.toBase58(),
      agentPays: agentView?.payer === AGENT.toBase58(),
      signers: agentView ? [...new Set(agentView.instructions.flatMap((ix) => ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey)))] : null,
      programs: agentView ? [...new Set(agentView.instructions.map((ix) => ix.programId))] : null,
      priorityFeeLamports: agentView?.config?.priorityFeeLamports?.toString() ?? null,
      networkFeeLamports: fee,
      simulation: simulated ? { err: simulated.err, units: simulated.units, loaded: simulated.loaded, lastLogs: simulated.logs.slice(-4) } : null,
      sentToChain: 0,
      keptBytes: kept.length,
    },
    null,
    1,
  ),
);
process.exit(0);
