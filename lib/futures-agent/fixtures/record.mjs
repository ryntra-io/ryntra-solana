// Records what the futures agent's tests read offline: Phoenix's SDK instructions for one futures vault and the agent's
// key (deposit, withdrawal, the TP/SL account, an open with its legs through Ryntra's builder, a close), Phoenix's own
// registration build for that vault, and the vault's trader account as mainnet's simulation leaves it after the open.
//
// SIMULATION ONLY: nothing is signed or sent; the keys are fixed public keys, the person's signature is simulated.
// Run from a checkout: `NODE_USE_ENV_PROXY=1 node lib/futures-agent/fixtures/record.mjs` → `phoenix.json`.

import { writeFileSync } from "node:fs";

import * as rise from "@ellipsis-labs/rise";
import web3 from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction } from "@solana/spl-token";

import { createSmartAccountInstruction, ownerExecuteInstruction, readProgramConfig, ssaAddress } from "../../mandate/ssa.ts";
import { lockSwapInstruction } from "../../phoenix/delegate.ts";
import { planOrder } from "../../phoenix/orders.ts";
import { buildV1Wire, kitInstruction } from "../../solana/v1-tx.ts";
import { futuresAccountsOf } from "../accounts.ts";
import { delegateInstruction } from "../policy.ts";

const { PublicKey, SystemProgram, TransactionInstruction } = web3;
const RPC = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com";
const API = "https://perp-api.phoenix.trade";
const BUILDER = "AAsopcXAB2WzeaTtCfuPS7nanGod8EefReaeVQCSopyN";
/*
 * PERSON — any mainnet wallet holding USDC and SOL, only as the simulated person (its signature is simulated, nothing is
 * sent); the recording names a synthetic key in its place, so no one's wallet is kept here. The agent — a fixed
 * throwaway public key.
 */
if (!process.env.PERSON) throw new Error("PERSON: a mainnet wallet with USDC and SOL to stand in for the person in the simulation.");
const HUMAN = new PublicKey(process.env.PERSON);
const SYNTHETIC_PERSON = "8hrsauRqbRPzVtiDPCS9RndvtwhzgFtWFTyzteUbomUq";
const AGENT = new PublicKey("FRFocmX1BFfMcAhRcoLC2FxYrxNva9ycgEhxULXc74P7");
const MARGIN = 50_000_000n;

const rpc = async (method, params) => (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json());
const web3Of = (ix) => new TransactionInstruction({ programId: new PublicKey(ix.programAddress), keys: ix.accounts.map((a) => ({ pubkey: new PublicKey(a.address), isSigner: a.role >= 2, isWritable: a.role % 2 === 1 })), data: Buffer.from(ix.data) });
const json = (ix) => ({ programId: ix.programId.toBase58(), keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(ix.data).toString("base64") });
const apiIx = (ix) => new TransactionInstruction({ programId: new PublicKey(ix.programId), keys: ix.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(ix.data) });

const configInfo = (await rpc("getAccountInfo", [ssaAddress.programConfig().toBase58(), { encoding: "base64" }])).result.value;
const config = readProgramConfig(Uint8Array.from(Buffer.from(configInfo.data[0], "base64")));
const settings = ssaAddress.settings(config.smartAccountIndex + 1n);
const accounts = futuresAccountsOf(settings, HUMAN, 1n, 60);
const vault = accounts.vault.toBase58();

const plain = rise.createPhoenixClient({ apiUrl: API, ws: false });
const flighted = rise.createPhoenixClient({ apiUrl: API, ws: false, flight: { builderAuthority: BUILDER } });
await plain.exchange.ready();
await flighted.exchange.ready();
const markets = await (await fetch(`${API}/v1/view/exchange/markets`)).json();
const sol = (Array.isArray(markets) ? markets : markets.markets).find((m) => m.symbol === "SOL");
const stats = await (await fetch(`${API}/v1/markets/stats/latest`)).json();
const mark = Number(stats.markets.find((m) => m.symbol === "SOL").mark_price);
const units = { tickSize: Number(sol.tickSize), baseLotsDecimals: Number(sol.baseLotsDecimals) };
const ticks = (usd) => BigInt(Math.round((usd * 1e6) / (units.tickSize * 10 ** units.baseLotsDecimals)));
const lots = BigInt(Math.floor(((Number(MARGIN) / 1e6) * 3 * 0.97 / mark) * 10 ** units.baseLotsDecimals));

const deposit = (await plain.ixs.buildDepositIxs({ authority: vault, amount: MARGIN, traderPdaIndex: 0, traderSubaccountIndex: 0 })).instructions.map(web3Of);
const withdraw = (await plain.ixs.buildWithdrawIxs({ authority: vault, amount: 30_000_000n, traderPdaIndex: 0, traderSubaccountIndex: 0 })).instructions.map(web3Of);
const createConditional = web3Of(await plain.ixs.buildCreateConditionalOrdersAccount({ authority: vault, payer: HUMAN.toBase58(), capacity: 32 }));
const sdkDelegate = web3Of(await plain.ixs.buildDelegateTrader({ traderWallet: vault, traderPdaIndex: 0, traderSubaccountIndex: 0, newPositionAuthority: AGENT.toBase58() }));
const register = await (await fetch(`${API}/v1/exchange/build-register-ixs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ traderAuthority: vault, txFeePayer: HUMAN.toBase58(), maxPositions: 32 }) })).json();

const base = { owner: vault, symbol: "SOL", signer: AGENT.toBase58(), format: "v1" };
const facts = { assetId: Number(sol.assetId), order: null, resting: [], conditionals: [] };
const open = planOrder({ ...facts, request: { ...base, kind: "open", side: "long", type: "market", tif: "fok", sizeLots: lots, priceTicks: null, slippageBps: 50, tpTicks: ticks(mark * 1.1), slTicks: ticks(mark * 0.95), tpPercent: 100, slPercent: 100, depositMicro: 0n }, worstTicks: ticks(mark * 1.005), position: null, conditionalAccount: true });
const close = planOrder({ ...facts, request: { ...base, kind: "reduce", sizeLots: lots, close: true, slippageBps: 50 }, worstTicks: ticks(mark * 0.995), position: { lots, conditionalIndexes: [1] }, conditionalAccount: true });
const stepJson = (steps) => JSON.parse(JSON.stringify(steps, (k, v) => (typeof v === "bigint" ? { $big: v.toString() } : v)));
async function built(steps, signer = AGENT.toBase58()) {
  const out = [];
  for (const step of steps) {
    const who = { authority: vault, positionAuthority: signer };
    if (step.ix === "market") out.push(await flighted.ixs.buildPlaceMarketOrder({ ...who, symbol: "SOL", orderPacket: step.packet }));
    else if (step.ix === "positionConditional") out.push(await flighted.ixs.buildPlacePositionConditionalOrder({ ...who, payer: signer, symbol: "SOL", greaterTriggerOrder: step.greater, lessTriggerOrder: step.less, sizePercent: step.sizePercent }));
    else if (step.ix === "cancelConditional") {
      const trader = accounts.trader.toBase58();
      out.push(rise.buildCancelConditionalOrderIx({ traderAccount: trader, traderWallet: signer, orderbook: sol.marketPubkey, traderConditionalOrders: accounts.conditional.toBase58(), conditionalOrderIndex: step.index, disableFirst: true, disableSecond: true }));
    } else throw new Error(step.ix);
  }
  return out.map(web3Of);
}
const openIx = await built(open.steps);
const closeIx = await built(close.steps);
const root = plain.exchange.snapshot().exchange.currentAuthorities.rootAuthority;

/* The trader account after her enable and the agent's open, as mainnet's simulation leaves it. */
const blockhash = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])).result.value;
const setup = [
  createSmartAccountInstruction({ creator: HUMAN, treasury: config.treasury, settings }),
  ...register.instructions.map(apiIx),
  createAssociatedTokenAccountIdempotentInstruction(HUMAN, accounts.vaultUsdc, accounts.vault, new PublicKey(sol ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" : "")),
  createAssociatedTokenAccountIdempotentInstruction(HUMAN, accounts.vaultPhoenixUsd, accounts.vault, new PublicKey("PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A")),
  createTransferCheckedInstruction(accounts.humanUsdc, new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), accounts.vaultUsdc, HUMAN, MARGIN, 6),
  createConditional,
  ownerExecuteInstruction({ settings, signer: HUMAN, accountIndex: 60, instructions: [deposit[1], deposit[2], lockSwapInstruction(vault), delegateInstruction(accounts, AGENT)] }),
  SystemProgram.transfer({ fromPubkey: HUMAN, toPubkey: AGENT, lamports: 20_000_000 }),
];
const wire = buildV1Wire({ owner: HUMAN.toBase58(), instructions: [...setup, ...openIx].map(kitInstruction), blockhash: blockhash.blockhash, lastValidBlockHeight: blockhash.lastValidBlockHeight, limits: { computeUnitLimit: 1_400_000, loadedAccountsDataSizeLimit: 64 * 1024 * 1024, priorityFeeLamports: 0n } });
const simulated = (await rpc("simulateTransaction", [wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { addresses: [accounts.trader.toBase58()], encoding: "base64" } }])).result.value;
if (simulated.err) throw new Error(`the enable and open did not simulate: ${JSON.stringify(simulated.err)}`);

writeFileSync(
  new URL("./phoenix.json", import.meta.url),
  `${JSON.stringify(
    {
      note: "Recorded from Phoenix's SDK and mainnet simulation (nothing signed or sent) by record.mjs.",
      at: new Date().toISOString().slice(0, 10),
      human: HUMAN.toBase58(),
      agent: AGENT.toBase58(),
      settings: settings.toBase58(),
      vaultIndex: 60,
      builder: BUILDER,
      flightRoot: root,
      market: { symbol: "SOL", assetId: Number(sol.assetId), orderbook: sol.marketPubkey, spline: sol.splinePubkey, units, markUsd: mark },
      margin: MARGIN.toString(),
      lots: lots.toString(),
      deposit: deposit.map(json),
      withdraw: withdraw.map(json),
      withdrawAmount: "30000000",
      createConditional: json(createConditional),
      sdkDelegate: json(sdkDelegate),
      register,
      open: { steps: stepJson(open.steps), instructions: openIx.map(json) },
      close: { steps: stepJson(close.steps), instructions: closeIx.map(json) },
      traderAfterOpen: simulated.accounts[0].data[0],
    },
    null,
    1,
  )}\n`.replaceAll(HUMAN.toBase58(), SYNTHETIC_PERSON),
);
console.log(`recorded: vault ${vault}, trader ${accounts.trader.toBase58()}, lots ${lots}, mark $${mark}`);
plain.dispose?.();
flighted.dispose?.();
process.exit(0);
