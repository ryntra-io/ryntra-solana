/**
 * The real ports of the futures agent: Phoenix's public API and its SDK (`@ellipsis-labs/rise`, the version in
 * package.json) for the market and the instructions, and the mainnet endpoints for reads, simulation and sending. No key.
 */

import "server-only";

import { buildCancelConditionalOrderIx, type PhoenixClient } from "@ellipsis-labs/rise";
import { Connection, TransactionInstruction } from "@solana/web3.js";

import { mandateConnection } from "../mandate/service.server.ts";
import { sharedPhoenixClient } from "../phoenix/client.server.ts";
import { web3Instruction, type KitInstruction } from "../phoenix/collateral.ts";
import { PHOENIX_API_URL } from "../phoenix/market-data.ts";
import { builderOf, conditionalOrdersOf, type PlanStep } from "../phoenix/orders.ts";
import { traderAccountOf } from "../phoenix/collateral.ts";
import { marketFactsFrom } from "../phoenix/orders-facts.ts";
import type { AccountRead, ChainPort, MarketInfo, PhoenixPort, Simulated } from "./ports.ts";
import { registerRequest } from "./register.ts";

type Env = Readonly<Record<string, string | undefined>>;

const CALL_MS = 8_000;

async function getJson(path: string): Promise<unknown | null> {
  try {
    const response = await fetch(`${PHOENIX_API_URL}${path}`, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(CALL_MS) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

async function postJson(path: string, body: unknown): Promise<Readonly<{ ok: boolean; status: number; json: unknown }>> {
  try {
    const response = await fetch(`${PHOENIX_API_URL}${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(CALL_MS * 2) });
    return { ok: response.ok, status: response.status, json: await response.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const positive = (value: unknown): number | null => {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

/** The market's facts with what the agent adds: yesterday's mark (the day's side) and the first tier's leverage. */
export async function readMarketInfo(symbol: string): Promise<MarketInfo | null> {
  const [config, stats] = await Promise.all([getJson("/v1/view/exchange/markets"), getJson("/v1/markets/stats/latest")]);
  const list = Array.isArray(config) ? config : isObject(config) && Array.isArray(config.markets) ? config.markets : null;
  if (!list) return null;
  const facts = marketFactsFrom(list, stats, symbol);
  if (!facts || facts.markUsd === null) return null;
  const listed = list.find((entry) => isObject(entry) && typeof entry.symbol === "string" && entry.symbol.toUpperCase() === symbol.toUpperCase()) as Record<string, unknown> | undefined;
  const tiers = Array.isArray(listed?.leverageTiers) ? listed.leverageTiers : [];
  const leverages = tiers.map((tier) => (isObject(tier) ? positive(tier.maxLeverage) : null)).filter((value): value is number => value !== null);
  const statsList = isObject(stats) && Array.isArray(stats.markets) ? stats.markets : [];
  const stat = statsList.find((entry) => isObject(entry) && typeof entry.symbol === "string" && entry.symbol.toUpperCase() === symbol.toUpperCase()) as Record<string, unknown> | undefined;
  return {
    symbol: facts.symbol,
    assetId: facts.assetId,
    orderbook: facts.orderbook,
    spline: facts.spline,
    units: facts.units,
    markUsd: facts.markUsd,
    prevDayMarkUsd: positive(stat?.prev_day_mark_price),
    maxLeverage: leverages.length ? Math.floor(Math.max(...leverages)) : null,
    active: facts.status === "active",
  };
}

/* The server's one SDK client per builder setting (`../phoenix/client.server.ts`): made again every ten minutes, and let
   go at once when its snapshot failed. */
function phoenix(builder: string | null): PhoenixClient {
  return sharedPhoenixClient(builder);
}

const web3 = (instruction: unknown): TransactionInstruction => web3Instruction(instruction as KitInstruction);

export function phoenixPort(env: Env): PhoenixPort {
  const builder = builderOf(env);
  return {
    market: readMarketInfo,
    builder: () => builder,
    async flightRoot() {
      const client = phoenix(builder);
      await client.exchange.ready();
      const root = client.exchange.snapshot().exchange.currentAuthorities.rootAuthority;
      return typeof root === "string" && root.length > 0 ? root : null;
    },
    async buildRegister(payer, vault) {
      const answer = await postJson("/v1/exchange/build-register-ixs", registerRequest(payer, vault));
      return answer.ok ? answer.json : null;
    },
    async sendRegister(body) {
      const answer = await postJson("/v1/exchange/send-register-ixs", body);
      return { ok: answer.ok, status: answer.status };
    },
    async deposit(vault, amountMicro) {
      const built = await phoenix(null).ixs.buildDepositIxs({ authority: vault as never, amount: amountMicro, traderPdaIndex: 0, traderSubaccountIndex: 0 });
      return built.instructions.map(web3);
    },
    async withdraw(vault, amountMicro) {
      const built = await phoenix(null).ixs.buildWithdrawIxs({ authority: vault as never, amount: amountMicro, traderPdaIndex: 0, traderSubaccountIndex: 0 });
      return built.instructions.map(web3);
    },
    async createConditional(vault, payer) {
      return web3(await phoenix(null).ixs.buildCreateConditionalOrdersAccount({ authority: vault as never, payer: payer as never, capacity: 32 }));
    },
    async steps(input) {
      const client = phoenix(input.routed ? builder : null);
      const authority = input.vault as never;
      const signs = input.signer ? { positionAuthority: input.signer as never } : {};
      const pays = input.signer ? { positionAuthority: input.signer as never, payer: input.signer as never } : {};
      const out: TransactionInstruction[] = [];
      for (const step of input.steps as readonly PlanStep[]) {
        switch (step.ix) {
          case "market":
            out.push(web3(await client.ixs.buildPlaceMarketOrder({ authority, ...signs, symbol: input.symbol as never, orderPacket: step.packet })));
            break;
          case "positionConditional":
            out.push(web3(await client.ixs.buildPlacePositionConditionalOrder({ authority, ...pays, symbol: input.symbol as never, greaterTriggerOrder: step.greater, lessTriggerOrder: step.less, sizePercent: step.sizePercent })));
            break;
          case "createConditional":
            out.push(web3(await client.ixs.buildCreateConditionalOrdersAccount({ authority, ...pays, capacity: step.capacity })));
            break;
          case "cancelConditional": {
            await client.exchange.ready();
            const context = client.exchange.instructionContext(input.symbol as never);
            if (!context) throw new Error(`Phoenix's snapshot has no market ${input.symbol}.`);
            const trader = traderAccountOf(input.vault);
            out.push(web3(buildCancelConditionalOrderIx({ traderAccount: trader as never, traderWallet: (input.signer ?? input.vault) as never, orderbook: context.market.marketPubkey as never, traderConditionalOrders: conditionalOrdersOf(trader) as never, conditionalOrderIndex: step.index, disableFirst: true, disableSecond: true })));
            break;
          }
          default:
            throw new Error(`The agent places no ${step.ix}.`);
        }
      }
      return out;
    },
  };
}

const within = <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The endpoint did not answer in time.")), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

const CONFIRM_MS = 30_000;
const POLL_MS = 1_500;

export function chainPort(connection: Connection = mandateConnection("mainnet")): ChainPort {
  return {
    async accounts(addresses) {
      try {
        const infos = await within(connection.getMultipleAccountsInfo([...addresses], "confirmed"), CALL_MS);
        return infos.map((info): AccountRead => (info ? { owner: info.owner, data: Uint8Array.from(info.data), lamports: info.lamports } : null));
      } catch {
        return null;
      }
    },
    async blockhash() {
      try {
        return await within(connection.getLatestBlockhash("confirmed"), CALL_MS);
      } catch {
        return null;
      }
    },
    async seconds() {
      try {
        const slot = await within(connection.getSlot("confirmed"), CALL_MS);
        const time = await within(connection.getBlockTime(slot), CALL_MS);
        return time === null ? null : BigInt(time);
      } catch {
        return null;
      }
    },
    async simulate(wireBase64): Promise<Simulated | null> {
      /* Raw JSON-RPC: web3.js reads no v1 transaction, and the agent's are v1. */
      try {
        const response = await fetch(connection.rpcEndpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "simulateTransaction", params: [wireBase64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed" }] }),
          signal: AbortSignal.timeout(CALL_MS),
        });
        const answer = (await response.json()) as { result?: { value?: { err: unknown; unitsConsumed?: number; loadedAccountsDataSize?: number; logs?: string[] } } };
        const value = answer.result?.value;
        if (!value) return null;
        return { err: value.err ?? null, units: value.unitsConsumed ?? null, loaded: value.loadedAccountsDataSize ?? null, logs: value.logs ?? [] };
      } catch {
        return null;
      }
    },
    async send(bytes) {
      return within(connection.sendRawTransaction(bytes, { skipPreflight: true, maxRetries: 3 }), CALL_MS);
    },
    async confirm(signature) {
      const until = Date.now() + CONFIRM_MS;
      while (Date.now() < until) {
        try {
          const status = (await within(connection.getSignatureStatuses([signature], { searchTransactionHistory: false }), CALL_MS)).value[0];
          if (status?.err) return "failed";
          if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return "landed";
        } catch {
          /* Asked again. */
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
      return "unknown";
    },
    async status(signature) {
      try {
        const status = (await within(connection.getSignatureStatuses([signature], { searchTransactionHistory: true }), CALL_MS)).value[0];
        if (status?.err) return "failed";
        if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return "landed";
        return "unknown";
      } catch {
        return "unknown";
      }
    },
  };
}

