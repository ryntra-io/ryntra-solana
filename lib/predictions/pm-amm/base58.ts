/** Base58 (Bitcoin alphabet) of raw bytes — a signature's id, a `memcmp` filter. */

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes: Uint8Array | readonly number[]): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/** The bytes of a base58 string — an instruction's data as an RPC gives it; null when a letter is not of the alphabet. */
export function fromBase58(text: string): Uint8Array | null {
  let n = 0n;
  for (const letter of text) {
    const at = ALPHABET.indexOf(letter);
    if (at < 0) return null;
    n = n * 58n + BigInt(at);
  }
  const out: number[] = [];
  while (n > 0n) {
    out.unshift(Number(n % 256n));
    n /= 256n;
  }
  for (const letter of text) {
    if (letter !== "1") break;
    out.unshift(0);
  }
  return Uint8Array.from(out);
}
