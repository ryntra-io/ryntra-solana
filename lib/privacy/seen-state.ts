/**
 * Whether anyone can count a person's private balance from the outside — so no line on a screen says «your
 * balance is hidden» to someone whose balance is not.
 *
 * On the current ring money going in and coming out is public and tied to the wallet (`exposure.ts`: a deposit names
 * whose balance it lands in, a withdrawal names the wallet it pays): for a coin a person only ever hid and returned,
 * the balance is the sum of what went in less the sum of what came out, and anyone reads both on chain. What nobody
 * reads is the amount of a transfer inside the ring. So a coin's balance stops being countable only once a private
 * transfer of that coin came to the person or left them.
 *
 * - `counted` — at least one coin the person holds has had no private transfer: its balance is on chain in plain sums.
 *   Also the answer while the history is not read, is empty, or does not read as one: the safe side says «seen».
 * - `blurred` — every coin the person holds has had a private transfer, in or out: no sum of deposits and withdrawals
 *   gives the balance any more.
 *
 * A split or a merge moves the person's own money between its parts and tells an onlooker nothing new: it never blurs.
 * A link is funded by a private transfer and so blurs — until it is taken to a wallet, where its amount shows; the line
 * a screen writes from this never says more than «can't be counted from deposits and withdrawals».
 *
 * Pure: the private history (the SDK's `getPrivateTransactions` after a sync) and what the balance holds are handed in.
 */

export type BalanceSeen = 'counted' | 'blurred';

/** What a coin's balance needs to know of one history record: its coin, and whether it is a transfer inside the ring. */
type Read = Readonly<{ asset: string; inside: boolean }>;

function readOf(raw: unknown): Read | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { kind?: unknown; direction?: unknown; status?: unknown; asset?: unknown };
  if (record.status !== 'confirmed' || record.asset === undefined || record.asset === null) return null;
  const inside = record.kind === 'privateTransfer' && (record.direction === 'inbound' || record.direction === 'outbound');
  return { asset: String(record.asset), inside };
}

/** The coins that have had a private transfer to the person or from them. */
export function blurredCoins(records: readonly unknown[] | null | undefined): ReadonlySet<string> {
  const out = new Set<string>();
  if (!Array.isArray(records)) return out;
  for (const raw of records) {
    const read = readOf(raw);
    if (read?.inside) out.add(read.asset);
  }
  return out;
}

/**
 * Can the balance be counted from deposits and withdrawals? `held` — the coins the private balance holds now (by the
 * ring's name for each); absent — every coin the history names. Nothing held and nothing read is `counted`.
 */
export function balanceSeen(records: readonly unknown[] | null | undefined, held?: readonly string[] | null): BalanceSeen {
  if (!Array.isArray(records) || records.length === 0) return 'counted';
  const blurred = blurredCoins(records);
  if (blurred.size === 0) return 'counted';
  const coins = held ?? [...new Set(records.flatMap((raw) => readOf(raw)?.asset ?? []))];
  if (coins.length === 0) return 'counted';
  return coins.every((coin) => blurred.has(coin)) ? 'blurred' : 'counted';
}
