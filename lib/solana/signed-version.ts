/**
 * The message versions an agent's key signs: legacy and 0, nothing else.
 *
 * Every rule an agent's key signs by — the mandate's trade, the care, the autopay, the DLMM Pro care and the DLMM Pro
 * keeper — bounds the network fee the agent pays by the message's Compute Budget instructions. A message of version 1
 * (SIMD-0385) carries its compute-unit limit and its priority fee in its own config instead, which none of those rules
 * reads; from web3.js 1.99 `VersionedMessage.deserialize` reads such a message rather than throwing. So each rule asks
 * this first, right after reading the bytes: a version it was not written for is refused, whatever else it holds.
 * None of Ryntra's agents builds anything but version 0.
 *
 * Pure: no I/O.
 */

/** The reason every agent's rule gives for a message of another version. */
export const MESSAGE_VERSION_REFUSAL = "a message of a version other than legacy and 0";

/** Null for a legacy or a version-0 message; the refusal for any other. */
export function messageVersionRefusal(decoded: Readonly<{ version: unknown }>): string | null {
  return decoded.version === "legacy" || decoded.version === 0 ? null : MESSAGE_VERSION_REFUSAL;
}
