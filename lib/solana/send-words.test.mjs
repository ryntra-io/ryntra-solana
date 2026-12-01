// Run from repo root: node --test lib/solana/send-words.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { sendReadinessCopy, sendWarningCopy } from "../../app/solana/workspace/send/send-copy.ts";
import { SEND_CHECK_UK, sendCheckUkrainian } from "./send-words.ts";

const WARNINGS = [
  "NON_TRANSFERABLE", "PAUSED", "SOURCE_FROZEN", "SOURCE_STATE_UNREADABLE", "DESTINATION_FROZEN", "DEFAULT_ACCOUNT_STATE_FROZEN",
  "CONFIDENTIAL_TRANSFER_PROOF_REQUIRED", "CONFIDENTIAL_TRANSFER_CONFIGURED", "TRANSFER_HOOK", "HOOK_ACCOUNTS_UNAVAILABLE",
  "PERMANENT_DELEGATE", "FREEZE_AUTHORITY", "TRANSFER_FEE", "MEMO_REQUIREMENT_UNREADABLE", "MEMO_TRANSFER_REQUIRED",
  "UNKNOWN_EXTENSION", "EMERGENCY_STOP", "SIMULATION", "FEE_PRICED", "RENT_VISIBLE", "PROGRAMS_SUPPORTED", "REVIEW_PROOF",
  "SETTLEMENT_STORE", "INDEPENDENT_READBACK",
];
const READINESS = ["SIMULATION_MISSING", "SIMULATION_FAILED", "POLICY_NOT_CLEAR", "SUPPORT_BLOCKED", "SUPPORT_NOT_ESTABLISHED", "BASE_FEE_UNKNOWN", "REVIEW_PROOF_UNSIGNED", "ANYTHING_ELSE"];

test("every sentence the transfer check can say has its Ukrainian, and nothing else is kept", () => {
  const said = new Set(["This transfer cannot be sent."]);
  for (const code of WARNINGS) said.add(sendWarningCopy(code, (english) => english));
  for (const code of READINESS) said.add(sendReadinessCopy(code, (english) => english));
  said.delete(null);
  assert.deepEqual([...said].sort(), Object.keys(SEND_CHECK_UK).sort());
  for (const english of said) assert.match(sendCheckUkrainian(english), /[А-Яа-яІіЇїЄє]/, english);
});

test("a sentence without Ukrainian throws rather than mixing languages", () => {
  assert.throws(() => sendCheckUkrainian("A sentence nobody wrote."), /no Ukrainian/);
});
