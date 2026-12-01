/**
 * What the page of a private link stands on (`ClaimScreen.tsx`, `/private/claim#k=…`) — one answer from what was read,
 * whether a wallet is here and whether it takes private payments. Pure, so the page's every state is tested as a table.
 *
 * A link that could not be read used to leave one line and no way on: the person had no button at all. Now a
 * read that failed always offers the next step — connect a wallet (the read runs again once it is here), copy the link
 * on a phone with no wallet, or try again — and never the «take» buttons, which need what the link holds.
 */

export type ClaimRead = 'reading' | 'broken' | 'failed' | 'ready';

export type ClaimView =
  | 'reading'
  /** The link is cut or changed: nothing to do with it. */
  | 'broken'
  /** Not read, no wallet here: «Connect wallet», and the read runs again after it. */
  | 'unreadConnect'
  /** Not read, a phone's browser with no wallet: copy the link and open it in the wallet's browser. */
  | 'unreadCopy'
  /** Not read, a wallet is here: a quiet «Try again». */
  | 'unreadAgain'
  /** Taken on this page just now. */
  | 'taken'
  /** Read, and it holds nothing: someone took it already. */
  | 'empty'
  /** Read, holds money, no wallet: connect to take it. */
  | 'connect'
  /** Read, holds money, a phone with no wallet: copy the link. */
  | 'copy'
  /** Read, holds money, the wallet takes it in the open only. */
  | 'takeWallet'
  /** Read, holds money, the wallet has a private balance: privately first, the wallet beside it. */
  | 'takeBoth';

export type ClaimInput = Readonly<{
  read: ClaimRead;
  /** What the link holds, once read. */
  held: bigint | null;
  taken: boolean;
  /** A wallet is connected. */
  owner: boolean;
  /** The connected wallet takes private payments. */
  privateTo: boolean;
  /** A phone's browser where no wallet answers. */
  walletless: boolean;
}>;

export function claimView(input: ClaimInput): ClaimView {
  const { read, held, taken, owner, privateTo, walletless } = input;
  if (taken) return 'taken';
  if (read === 'reading') return 'reading';
  if (read === 'broken') return 'broken';
  if (read === 'failed' || held === null) {
    if (owner) return 'unreadAgain';
    return walletless ? 'unreadCopy' : 'unreadConnect';
  }
  if (held <= 0n) return 'empty';
  if (!owner) return walletless ? 'copy' : 'connect';
  return privateTo ? 'takeBoth' : 'takeWallet';
}

/** Whether a wallet that has just come should make the page read the link again: only a read that failed. */
export function readsAgainWith(read: ClaimRead, owner: boolean): boolean {
  return owner && read === 'failed';
}
