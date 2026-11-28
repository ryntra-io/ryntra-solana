import "server-only";

import { readBlockhashLife, web3ChainReader } from "../solana/blockhash-life.ts";

import { collateralConnections } from "./collateral.server.ts";
import { PHOENIX_API_URL } from "./market-data.ts";
import { buildRegister as build, sendRegister as send, type OnboardDeps, type RegisterBuild, type RegisterSent } from "./onboard-flow.ts";
import { registerCost, registerHeadroom, registerKeyConfigured, REGISTER_LAMPORTS_MEASURED, TOKEN_ACCOUNT_BYTES, TRADER_ACCOUNT_BYTES } from "./onboard.ts";
import { readFuturesAccount } from "./read.server.ts";

const CALL_MS = 12_000;
const READ_MS = 8_000;

async function postPhoenix(path: string, body: unknown) {
  try {
    const response = await fetch(`${PHOENIX_API_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(CALL_MS),
    });
    return { ok: response.ok, status: response.status, json: (await response.json().catch(() => null)) as unknown };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

function deps(): OnboardDeps {
  return {
    env: process.env,
    now: Date.now,
    connections: collateralConnections(),
    post: postPhoenix,
    async accountState(owner) {
      const read = await readFuturesAccount(owner);
      return read.ok ? read.value.state : null;
    },
    blockhashLife: (connection, lastValidBlockHeight) => readBlockhashLife(web3ChainReader(connection, READ_MS), lastValidBlockHeight),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

/** The rents, read from the chain and kept a while: they change with the cluster's rate, not by the minute. */
const RENT_KEEP_MS = 10 * 60_000;
/** A failed read is not asked again for a minute: the GET is not throttled. */
const RENT_RETRY_MS = 60_000;
let rentsSeen: Readonly<{ account: number; token: number; at: number }> | null = null;
let rentsFailedAt = 0;

async function rents(): Promise<Readonly<{ account: number; token: number }> | null> {
  if (rentsSeen && Date.now() - rentsSeen.at < RENT_KEEP_MS) return rentsSeen;
  if (Date.now() - rentsFailedAt < RENT_RETRY_MS) return rentsSeen;
  for (const connection of collateralConnections()) {
    try {
      const [account, token] = await Promise.all([connection.getMinimumBalanceForRentExemption(TRADER_ACCOUNT_BYTES), connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_BYTES)]);
      rentsSeen = { account, token, at: Date.now() };
      return rentsSeen;
    } catch {
      /* The next endpoint. */
    }
  }
  rentsFailedAt = Date.now();
  return rentsSeen;
}

/**
 * Whether accounts open from the ticket here (the seal's key is set; who may open one is the orders' gate, asked on
 * each build), what the wallet pays once for one, and what it keeps beside that for its first deposit (lamports).
 */
export async function registerTerms(): Promise<Readonly<{ open: boolean; costLamports: number; headroomLamports: number }>> {
  const read = await rents();
  return {
    open: registerKeyConfigured(process.env),
    costLamports: read ? registerCost(read.account) : REGISTER_LAMPORTS_MEASURED,
    headroomLamports: registerHeadroom(read?.token ?? 2_039_280),
  };
}

export function buildRegister(owner: string): Promise<RegisterBuild> {
  return build(owner, deps());
}

export function sendRegister(body: unknown): Promise<RegisterSent> {
  return send(body, deps());
}
