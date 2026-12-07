/**
 * The judge's own memo line beside the result's (`../rule/rule.ts` writes `ryntra:result:1|…`): the launch's rent going
 * back to the wallet that put it aside, `ryntra:rent:1|v=<vault>`. It names the pari the transfer belongs to, so the
 * signer's bounds know whose rent it is, and anyone reading the judge's history sees which pari's rent went back.
 *
 * Pure.
 */

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The rent of `vault`'s launch, going back: `ryntra:rent:1|v=<vault>`. */
export function rentMemo(vault: string): string {
  if (!ADDRESS.test(vault)) throw new RangeError("a vault is a base58 address");
  return `ryntra:rent:1|v=${vault}`;
}

/** The vault a rent memo names; null for any other text. */
export function readRentMemo(text: string): string | null {
  const m = /^ryntra:rent:1\|v=([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(text);
  return m ? m[1]! : null;
}
