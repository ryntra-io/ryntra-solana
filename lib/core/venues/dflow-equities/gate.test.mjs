// Run from repo root: node --test lib/core/venues/dflow-equities/gate.test.mjs
//
// The equities gate held to DFlow's own bytes — the developer host's answers of 2026-12-02
// (`./fixtures/dev-host-2026-12-02.json`) — and to transactions built here as the RFQ order program's pages state
// them, each bent one way a tampered answer could be. Nothing here reaches a network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { EQUITY_PRIORITY_CEILING_LAMPORTS, EQUITY_RENT_CEILING_LAMPORTS, equityBytesVerdict, equityEffectsVerdict } from "./gate.ts";
import { ORDER_EVENT_TYPES, RFQ_ORDER_PROGRAMS, fillOutcomeOf, readFillData, readOrderEvent, rfqEventsOf } from "./rfq-program.ts";
import { PROGRAM, TOKEN_2022_PROGRAM, USDC, approveCall, cast, extraSigner, feeEvent, foreignCall, fresh, orderAccount, orderEvent, orderInstructions, tokenAccount, wallet, wireOf } from "./testing.mjs";

const LIVE = JSON.parse(readFileSync(new URL("./fixtures/dev-host-2026-12-02.json", import.meta.url), "utf8"));
const AAPL = "AAPLEDt8RpzPgXyhvFzkMBofvFSQw9gpeMCoUdPdLnB8";

const AMOUNT = 50_000_000n;
const GROSS = 17_510_237_444n;
const FEE = 17_510_237n;
const NET = GROSS - FEE;

const askOf = (c, over = {}) => ({ person: c.person.pubkey, inputMint: c.stock, outputMint: USDC, amountRaw: AMOUNT.toString(), fee: { bps: 10, account: c.feeAccount, owner: c.feeWallet, mint: USDC }, ...over });
const SYNC = { kind: "rfq-sync", inAmountRaw: AMOUNT.toString(), minOutRaw: NET.toString(), feeMode: "outputMint" };
const bytesOfCase = (bend = {}, options = {}, ticket = SYNC) => {
  const c = cast();
  const built = orderInstructions(c, { ...options, bend: typeof bend === "function" ? bend(c) : bend });
  return { c, verdict: equityBytesVerdict(wireOf(c, built.instructions, options.priority), askOf(c, options.ask ?? {}), ticket) };
};
const refused = (verdict, code) => {
  assert.equal(verdict.ok, false, `expected ${code}, the bytes passed`);
  assert.equal(verdict.code, code);
};

/* ------------------------------------------------------------------ the bytes */

test("DFlow's own fill from the developer host passes: the person and the maker its fill names, the documented program, Ryntra's fee account", () => {
  const answer = LIVE.syncSell.response;
  const verdict = equityBytesVerdict(
    answer.transaction,
    { person: LIVE.person, inputMint: AAPL, outputMint: USDC, amountRaw: answer.inAmount, fee: { bps: 10, account: LIVE.feeAccount, owner: "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N", mint: USDC } },
    { kind: "rfq-sync", inAmountRaw: answer.inAmount, minOutRaw: answer.minOutAmount, feeMode: answer.platformFee.mode },
  );
  assert.equal(verdict.ok, true);
  assert.equal(verdict.mode, "sync");
  assert.equal(verdict.program, RFQ_ORDER_PROGRAMS[1]);
  assert.equal(verdict.accounts[0], LIVE.person);
  assert.deepEqual(verdict.accounts.slice(0, verdict.wire.header.numSignerAccounts), [LIVE.person, verdict.maker]);
  /* Two signatures at Solana's base fee and the message's own priority fee. */
  assert.equal(verdict.networkFeeLamports, 10_000n + BigInt(answer.prioritizationFeeLamports));
  /* The price in the fill's data is the answer's own: the gross, of which Ryntra's rate leaves the person the answer's amount. */
  const fill = verdict.wire.instructions.map((instruction) => readFillData(instruction.data)).find(Boolean);
  assert.equal(fill.quotedIn, BigInt(answer.inAmount));
  assert.equal(fillOutcomeOf({ escrow: fill.quotedIn, quotedIn: fill.quotedIn, quotedOut: fill.quotedOut, platformFeeUbps: 1000, feeOnInput: false }).personReceives, BigInt(answer.outAmount));
  assert.equal(fillOutcomeOf({ escrow: fill.quotedIn, quotedIn: fill.quotedIn, quotedOut: fill.quotedOut, platformFeeUbps: 1000, feeOnInput: false }).fee, BigInt(answer.platformFee.amount));
});

test("the same live bytes are refused for another wallet, another fee account, a higher minimum", () => {
  const answer = LIVE.syncSell.response;
  const ask = { person: LIVE.person, inputMint: AAPL, outputMint: USDC, amountRaw: answer.inAmount, fee: { bps: 10, account: LIVE.feeAccount, owner: "x", mint: USDC } };
  const ticket = { kind: "rfq-sync", inAmountRaw: answer.inAmount, minOutRaw: answer.minOutAmount, feeMode: "outputMint" };
  refused(equityBytesVerdict(answer.transaction, { ...ask, person: fresh() }, ticket), "PAYER_NOT_PERSON");
  refused(equityBytesVerdict(answer.transaction, { ...ask, fee: { ...ask.fee, account: fresh() } }, ticket), "FEE_ELSEWHERE");
  refused(equityBytesVerdict(answer.transaction, ask, { ...ticket, minOutRaw: (BigInt(answer.minOutAmount) + 1n).toString() }), "OUTPUT_SHORT");
  refused(equityBytesVerdict(answer.transaction, { ...ask, outputMint: fresh() }, ticket), "MINT_MISMATCH");
  refused(equityBytesVerdict(answer.transaction, ask, { ...ticket, kind: "rfq-async" }), "MODE_MISMATCH");
});

test("a fill settled by a program DFlow's pages do not name is refused — the developer host's own answers with three signers", () => {
  for (const name of ["partnerSyncSell", "partnerEscrowBuy"]) {
    const answer = LIVE[name].response;
    const verdict = equityBytesVerdict(
      answer.transaction,
      { person: LIVE.person, inputMint: answer.inputMint, outputMint: answer.outputMint, amountRaw: answer.inAmount, fee: { bps: 0, account: null, owner: null, mint: null } },
      { kind: answer.executionMode === "async" ? "rfq-async" : "rfq-sync", inAmountRaw: answer.inAmount, minOutRaw: answer.minOutAmount, feeMode: null },
    );
    refused(verdict, "PROGRAM_UNKNOWN");
  }
});

test("an order built as the pages state it passes, with and without a fee, a buy and a sell", () => {
  assert.equal(bytesOfCase().verdict.ok, true);
  const free = bytesOfCase({}, { fee: false, ask: { fee: { bps: 0, account: null, owner: null, mint: null } } }, { ...SYNC, minOutRaw: GROSS.toString(), feeMode: null });
  assert.equal(free.verdict.ok, true);
  const c = cast();
  const buy = orderInstructions(c, { side: "buy", amount: 350_000_000n, quotedIn: 349_650_000n, quotedOut: 992_761n });
  const verdict = equityBytesVerdict(wireOf(c, buy.instructions), askOf(c, { inputMint: USDC, outputMint: c.stock, amountRaw: "350000000" }), { kind: "rfq-sync", inAmountRaw: "350000000", minOutRaw: "992761", feeMode: "inputMint" });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.maker, c.maker);
  assert.equal(verdict.order, c.order);
});

test("tampered fills are refused before any wallet: an extra signer, a foreign receiver or refund, the fee elsewhere or missing", () => {
  refused(bytesOfCase(() => ({ extra: [extraSigner(fresh())] })).verdict, "ACCOUNT_CALL");
  refused(bytesOfCase(() => ({ rentRecipient: fresh() })).verdict, "SIGNERS");
  refused(bytesOfCase(() => ({ destinationWallet: fresh() })).verdict, "RECEIVER_NOT_PERSON");
  refused(bytesOfCase(() => ({ refundWallet: fresh() })).verdict, "REFUND_NOT_PERSON");
  refused(bytesOfCase(() => ({ feeRecipient: fresh() })).verdict, "FEE_ELSEWHERE");
  refused(bytesOfCase({}, { fee: false }).verdict, "FEE_MISSING");
  refused(bytesOfCase(() => ({ makerWritable: true })).verdict, "MAKER");
  refused(bytesOfCase(() => ({ fillOrder: fresh() })).verdict, "ORDER_CALL");
  refused(bytesOfCase(() => ({ inputMint: fresh() })).verdict, "MINT_MISMATCH");
});

test("a price below the ticket's minimum, a call no order carries, a wrong mode and a priority fee over the ceiling are refused", () => {
  refused(bytesOfCase(() => ({ fillQuotedOut: GROSS - 2_000n })).verdict, "OUTPUT_SHORT");
  refused(bytesOfCase((c) => ({ extra: [foreignCall(fresh(), c.person.pubkey)] })).verdict, "PROGRAM_UNKNOWN");
  refused(bytesOfCase((c) => ({ extra: [approveCall(c.personStock, fresh(), c.person.pubkey)] })).verdict, "PROGRAM_UNKNOWN");
  refused(bytesOfCase(() => ({ ataWallet: fresh() })).verdict, "ACCOUNT_CALL");
  refused(bytesOfCase(() => ({ openDiscriminator: Uint8Array.from([136, 239, 94, 148, 191, 126, 236, 96]) })).verdict, "ORDER_CALL");
  refused(bytesOfCase({}, {}, { ...SYNC, kind: "rfq-async" }).verdict, "MODE_MISMATCH");
  refused(bytesOfCase({}, { fill: false }).verdict, "MODE_MISMATCH");
  refused(bytesOfCase({}, { priority: EQUITY_PRIORITY_CEILING_LAMPORTS + 1n }).verdict, "PRIORITY_OVER_CEILING");
  refused(equityBytesVerdict(null, askOf(cast()), SYNC), "NO_TRANSACTION");
  refused(equityBytesVerdict("not base64!", askOf(cast()), SYNC), "UNREADABLE");
});

test("an order that fills later is signed by the person alone; any other signer on it is refused", () => {
  const ASYNC = { kind: "rfq-async", inAmountRaw: "1000000000", minOutRaw: "2820047", feeMode: "inputMint" };
  const c = cast();
  const ask = askOf(c, { inputMint: USDC, outputMint: c.stock, amountRaw: "1000000000" });
  const open = orderInstructions(c, { side: "buy", fill: false, amount: 1_000_000_000n });
  const verdict = equityBytesVerdict(wireOf(c, open.instructions), ask, ASYNC);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.mode, "async");
  assert.equal(verdict.maker, null);
  assert.deepEqual(verdict.accounts.slice(0, verdict.wire.header.numSignerAccounts), [c.person.pubkey]);
  const withStranger = orderInstructions(c, { side: "buy", fill: false, amount: 1_000_000_000n, bend: { ataPayer: fresh() } });
  refused(equityBytesVerdict(wireOf(c, withStranger.instructions), ask, ASYNC), "ACCOUNT_CALL");
});

/* ------------------------------------------------------------------ the effects */

/** A sale of 50 shares as the simulation leaves it, every figure bendable. */
function soldCase(bend = {}) {
  const c = cast();
  const person = c.person.pubkey;
  const spent = bend.spent ?? AMOUNT;
  const got = bend.got ?? NET;
  const feePaid = bend.feePaid ?? FEE;
  const accounts = [
    { address: person, pre: wallet(1_000_000_000), post: wallet(1_000_000_000n - (bend.solOut ?? 11_347n)) },
    { address: c.personStock, pre: tokenAccount({ mint: c.stock, owner: person, amount: 80_000_000n, program: TOKEN_2022_PROGRAM }), post: bend.stockAfter ? bend.stockAfter(c) : tokenAccount({ mint: c.stock, owner: person, amount: 80_000_000n - spent, program: TOKEN_2022_PROGRAM }) },
    { address: c.personUsdc, pre: null, post: tokenAccount({ mint: USDC, owner: person, amount: got }) },
    { address: c.feeAccount, pre: bend.feeBefore ? bend.feeBefore(c) : tokenAccount({ mint: USDC, owner: c.feeWallet, amount: 12_742n }), post: tokenAccount({ mint: USDC, owner: c.feeWallet, amount: 12_742n + feePaid }) },
    ...(bend.otherAccount ? [bend.otherAccount(c)] : []),
  ];
  const base = { order: c.order, maker: c.maker, refundWallet: person, destinationWallet: person, inputMint: c.stock, outputMint: USDC, quotedIn: AMOUNT, quotedOut: GROSS, platformFeeUbps: 1000 };
  const open = orderEvent({ ...base, eventType: ORDER_EVENT_TYPES.open, inputAmount: AMOUNT, ...(bend.open ? bend.open(c) : {}) });
  const fill = orderEvent({ ...base, eventType: ORDER_EVENT_TYPES.fill, inputAmount: AMOUNT, outputAmount: got, feeMint: USDC, feeAmount: feePaid });
  const inner = bend.inner === null ? null : [{ program: c.program, data: open }, ...(bend.noFill ? [] : [{ program: c.program, data: fill }]), { program: c.program, data: feeEvent({ account: bend.feeTo ? bend.feeTo(c) : c.feeAccount, mint: USDC, amount: feePaid }) }];
  return { c, verdict: equityEffectsVerdict({ accounts, inner, ask: askOf(c), ticket: SYNC, bytes: { mode: "sync", program: c.program, maker: c.maker, order: c.order, networkFeeLamports: 11_347n } }) };
}
const refusedEffect = (bend, code) => {
  const { verdict } = soldCase(bend);
  assert.equal(verdict.ok, false, `expected ${code}, the effects passed`);
  assert.equal(verdict.code, code);
};

test("the effects of a fill: what left, what arrived, Ryntra's fee at the table's rate, the order's own events", () => {
  const { c, verdict } = soldCase();
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.effects, { mode: "sync", spentRaw: AMOUNT.toString(), gotRaw: NET.toString(), feeRaw: FEE.toString(), order: c.order, maker: c.maker, lastFillableSlot: null, wholeFillRaw: null });
});

test("a larger debit, a short credit, another coin leaving, and SOL past the fee and an order's rent are refused", () => {
  refusedEffect({ spent: AMOUNT + 1n, open: () => ({ inputAmount: AMOUNT + 1n }) }, "INPUT_OVER_TICKET");
  refusedEffect({ got: NET - 1n }, "OUTPUT_SHORT");
  const other = fresh();
  refusedEffect({ otherAccount: (c) => ({ address: fresh(), pre: tokenAccount({ mint: other, owner: c.person.pubkey, amount: 9n }), post: tokenAccount({ mint: other, owner: c.person.pubkey, amount: 4n }) }) }, "OTHER_COIN_OUT");
  refusedEffect({ solOut: 11_347n + EQUITY_RENT_CEILING_LAMPORTS + 1n }, "SOL_OVER_CEILING");
  refusedEffect({ spent: 0n, open: () => ({ inputAmount: 0n }) }, "NOTHING_SPENT");
});

test("an approval, an account changing hands and a new close authority on the person's account are refused", () => {
  refusedEffect({ stockAfter: (c) => tokenAccount({ mint: c.stock, owner: c.person.pubkey, amount: 30_000_000n, program: TOKEN_2022_PROGRAM, delegate: fresh() }) }, "APPROVAL");
  refusedEffect({ stockAfter: (c) => tokenAccount({ mint: c.stock, owner: fresh(), amount: 30_000_000n, program: TOKEN_2022_PROGRAM }) }, "OWNER_CHANGED");
  refusedEffect({ stockAfter: (c) => tokenAccount({ mint: c.stock, owner: c.person.pubkey, amount: 30_000_000n, program: TOKEN_2022_PROGRAM, closeAuthority: fresh() }) }, "CLOSE_AUTHORITY");
});

test("the order's own event must name the person as refunded and receiving, hold exactly what left her, and state Ryntra's rate", () => {
  refusedEffect({ open: () => ({ refundWallet: fresh() }) }, "REFUND_NOT_PERSON");
  refusedEffect({ open: () => ({ destinationWallet: fresh() }) }, "RECEIVER_NOT_PERSON");
  refusedEffect({ open: () => ({ inputAmount: AMOUNT - 5n }) }, "ESCROW_MISMATCH");
  refusedEffect({ open: () => ({ platformFeeUbps: 5000 }) }, "FEE_RATE");
  refusedEffect({ open: () => ({ maker: fresh() }) }, "MAKER");
  refusedEffect({ open: () => ({ order: fresh() }) }, "ORDER_MISMATCH");
  refusedEffect({ open: () => ({ outputMint: fresh() }) }, "MINT_MISMATCH");
  refusedEffect({ inner: null }, "EVENTS_UNREAD");
  refusedEffect({ noFill: true }, "NO_OPEN");
});

test("the fee: paid to another account, not paid, paid at another rate, or into a frozen account — each refused", () => {
  refusedEffect({ feeTo: () => fresh() }, "FEE_ELSEWHERE");
  refusedEffect({ feePaid: 0n, got: GROSS }, "FEE_MISSING");
  refusedEffect({ feePaid: FEE * 3n }, "FEE_RATE");
  refusedEffect({ feePaid: FEE / 2n, got: GROSS - FEE / 2n }, "FEE_RATE");
  refusedEffect({ feeBefore: (c) => tokenAccount({ mint: USDC, owner: c.feeWallet, amount: 12_742n, frozen: true }) }, "FEE_ACCOUNT");
  refusedEffect({ feeBefore: () => tokenAccount({ mint: USDC, owner: fresh(), amount: 12_742n }) }, "FEE_ACCOUNT");
});

test("an event written by another program is no event of the order program's", () => {
  const c = cast();
  const data = orderEvent({ eventType: 1, order: c.order, maker: c.maker, refundWallet: c.person.pubkey, destinationWallet: c.person.pubkey, inputMint: c.stock, outputMint: USDC, inputAmount: 5n });
  assert.equal(rfqEventsOf([{ program: fresh(), data }]).orders.length, 0);
  assert.equal(rfqEventsOf([{ program: PROGRAM, data }]).orders.length, 1);
  assert.equal(readOrderEvent(data).refundWallet, c.person.pubkey);
  assert.equal(readOrderEvent(data.subarray(0, 200)), null);
});

/** A buy of 1 000 USDC placed now and filled later, as the simulation of its opening leaves it. */
function placedCase(bend = {}) {
  const c = cast();
  const person = c.person.pubkey;
  const escrow = 1_000_000_000n;
  const quotedIn = 999_000_000n;
  const quotedOut = bend.quotedOut ?? 2_836_000n;
  const facts = { refundWallet: person, destinationWallet: person, maker: c.maker, inputMint: USDC, outputMint: c.stock, feeAccount: c.feeAccount, quotedIn, quotedOut, platformFeeUbps: 1000, flags: 1, lastFillableSlot: 476_372_700n, ...(bend.account ? bend.account(c) : {}) };
  const accounts = [
    { address: person, pre: wallet(1_000_000_000), post: wallet(1_000_000_000n - 5_000n - 5_101_680n) },
    { address: c.personUsdc, pre: tokenAccount({ mint: USDC, owner: person, amount: 1_500_000_000n }), post: tokenAccount({ mint: USDC, owner: person, amount: 500_000_000n }) },
    { address: c.vault, pre: null, post: tokenAccount({ mint: USDC, owner: c.order, amount: escrow }) },
    { address: c.order, pre: null, post: bend.noAccount ? null : orderAccount(facts, bend.accountProgram ?? c.program) },
  ];
  const inner = [{ program: c.program, data: orderEvent({ eventType: ORDER_EVENT_TYPES.open, order: c.order, maker: c.maker, refundWallet: person, destinationWallet: person, inputMint: USDC, outputMint: c.stock, inputAmount: escrow, quotedIn, quotedOut, platformFeeUbps: 1000 }) }];
  const ask = askOf(c, { inputMint: USDC, outputMint: c.stock, amountRaw: escrow.toString() });
  const ticket = { kind: "rfq-async", inAmountRaw: escrow.toString(), minOutRaw: "2820047", feeMode: "inputMint" };
  return { c, verdict: equityEffectsVerdict({ accounts, inner, ask, ticket, bytes: { mode: "async", program: c.program, maker: null, order: null, networkFeeLamports: 5_000n } }) };
}

test("an order that fills later: the escrow holds exactly the input, names the person as refunded and receiving, and states when it may last fill", () => {
  const { c, verdict } = placedCase();
  assert.equal(verdict.ok, true);
  assert.equal(verdict.effects.mode, "async");
  assert.equal(verdict.effects.spentRaw, "1000000000");
  assert.equal(verdict.effects.gotRaw, "0");
  assert.equal(verdict.effects.order, c.order);
  assert.equal(verdict.effects.maker, c.maker);
  assert.equal(verdict.effects.lastFillableSlot, "476372700");
  /* A whole fill by the pages' table: the fee on the input, the rest at the order's price. */
  assert.equal(verdict.effects.wholeFillRaw, ((1_000_000_000n - 1_000_000n) * 2_836_000n / 999_000_000n).toString());
});

test("an escrow that would refund or deliver to somebody else, pay the fee elsewhere, fill only at once, or price under the minimum is refused", () => {
  const code = (bend) => placedCase(bend).verdict.code;
  assert.equal(code({ account: () => ({ refundWallet: fresh() }) }), "REFUND_NOT_PERSON");
  assert.equal(code({ account: () => ({ rentRecipient: fresh() }) }), "REFUND_NOT_PERSON");
  assert.equal(code({ account: () => ({ destinationWallet: fresh() }) }), "RECEIVER_NOT_PERSON");
  assert.equal(code({ account: () => ({ feeAccount: fresh() }) }), "FEE_ELSEWHERE");
  assert.equal(code({ account: () => ({ platformFeeUbps: 9000 }) }), "FEE_RATE");
  assert.equal(code({ account: () => ({ flags: 3 }) }), "ORDER_MISMATCH");
  assert.equal(code({ account: () => ({ maker: fresh() }) }), "ORDER_MISMATCH");
  assert.equal(code({ account: () => ({ outputMint: fresh() }) }), "MINT_MISMATCH");
  assert.equal(code({ noAccount: true }), "ORDER_UNREAD");
  assert.equal(code({ accountProgram: fresh() }), "ORDER_UNREAD");
  assert.equal(code({ quotedOut: 2_000_000n }), "OUTPUT_SHORT");
});

test("a whole fill by «Fill Pricing»'s own three examples", () => {
  const order = { quotedIn: 201_000_000n, quotedOut: 1_005_000_000n, platformFeeUbps: 10_000 };
  assert.deepEqual(fillOutcomeOf({ ...order, escrow: 200_000_000n, feeOnInput: true }), { taken: 200_000_000n, makerReceives: 198_000_000n, fee: 2_000_000n, personReceives: 990_000_000n, returned: 0n });
  assert.deepEqual(fillOutcomeOf({ ...order, escrow: 200_000_000n, feeOnInput: false }), { taken: 200_000_000n, makerReceives: 200_000_000n, fee: 10_000_000n, personReceives: 990_000_000n, returned: 0n });
  const over = fillOutcomeOf({ ...order, escrow: 210_000_000n, feeOnInput: true });
  assert.equal(over.taken, 203_030_303n);
  assert.equal(over.returned, 6_969_697n);
  assert.equal(fillOutcomeOf({ ...order, escrow: 0n, feeOnInput: true }), null);
});
