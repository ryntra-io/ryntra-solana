/**
 * The delegate's routes wired (`delegate-flow.ts`): the configured Solana endpoints read, simulate and send;
 * the trader account's position authority is read from the chain by the orders' own reader. No key on the server.
 */

import "server-only";

import { readBlockhashLife, web3ChainReader } from "../solana/blockhash-life.ts";

import { collateralConnections } from "./collateral.server.ts";
import { buildDelegate as build, readDelegate as read, sendDelegate as send, type DelegateDeps } from "./delegate-flow.ts";
import { buildDeposit, readPositionAuthority, readSwapLocked } from "./orders.server.ts";

const READ_MS = 8_000;

function deps(): DelegateDeps {
  return {
    env: process.env,
    now: Date.now,
    connections: collateralConnections(),
    readPositionAuthority,
    readSwapLocked,
    blockhashLife: (connection, lastValidBlockHeight) => readBlockhashLife(web3ChainReader(connection, READ_MS), lastValidBlockHeight),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    buildDeposit,
  };
}

export const readDelegate = (body: unknown) => read(body, deps());
export const buildDelegate = (body: unknown) => build(body, deps());
export const sendDelegate = (body: unknown) => send(body, deps());
