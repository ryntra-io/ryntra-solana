/**
 * The collateral the one-tap row brings when it is turned on — one rule for what the row says and what the
 * wallet signs: the margin goes into the signature only while the row names its sum, and the row names it until that
 * signature is through. Off, after a failed try, with another app's key named — the sum stands under the switch and
 * turning on brings it; moving, the sum sent stands until the move ends; on, nothing is brought and nothing is said.
 */

export type OneTapTopUp = Readonly<{
  /** The sum the row names under the switch, in the person's money; null — no line. */
  amount: string | null;
  /** What turning on brings from the wallet in its signature, in micro-USDC; null — nothing. Never without `amount`. */
  deposit: bigint | null;
}>;

export function oneTapTopUp(input: Readonly<{
  /** A move of the key is under way (building, in the wallet, sending, sweeping). */
  moving: boolean;
  /** Which move. */
  action: 'enable' | 'stop' | null;
  /** The chain names this device's key: the switch turns it off, nothing is brought. */
  active: boolean;
  /** The collateral the order on the ticket brings from the wallet, as the engine counted it; null — the account carries it. */
  topUp: bigint | null;
  /** That sum, written for the person. */
  topUpText: string | null;
  /** The sum the move under way was started with; null — it brings nothing. */
  inFlight: string | null;
}>): OneTapTopUp {
  if (input.moving) return { amount: input.action === 'enable' ? input.inFlight : null, deposit: null };
  if (input.active || input.topUp === null || input.topUp <= 0n || !input.topUpText) return { amount: null, deposit: null };
  return { amount: input.topUpText, deposit: input.topUp };
}
