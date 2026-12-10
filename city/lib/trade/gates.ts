/**
 * The deployment's switches for trading in the city, read once from the build's environment.
 *
 * - `NEXT_PUBLIC_RYNTRA_CITY_TRADE` — trading from a tower: open to everyone since the live signed buy and sell on
 *   production; `closed` puts the cards back to «soon» without a code change. Swapping any coin for any coin rides on
 *   it: it is the same engine route and the same signature.
 * - `NEXT_PUBLIC_RYNTRA_CITY_SPOT` — limit and stop orders and «My orders»: open; `closed` keeps the card
 *   on the market price only.
 * - `NEXT_PUBLIC_RYNTRA_CITY_STOPS` — stops kept by the engine under the wallet: watched around the clock,
 *   the person told when one is reached. Open; `closed` — a stop stays on this device and is watched
 *   while Ryntra is open, as before. The engine's routes and cron read the same switch (`lib/stops/ready.ts`), and in
 *   production they also want the durable store, so a deployment without the database still keeps stops on the device.
 *
 * Every switch here is the emergency stop alone: only the word `closed` shuts it; unset, empty or anything else is open.
 */

export function tradeOpen(value: string | undefined): boolean {
  return value?.trim().toLowerCase() !== 'closed';
}

export function spotOpen(value: string | undefined): boolean {
  return value?.trim().toLowerCase() !== 'closed';
}

export const TRADE_OPEN = tradeOpen(process.env.NEXT_PUBLIC_RYNTRA_CITY_TRADE);
export const SPOT_OPEN = spotOpen(process.env.NEXT_PUBLIC_RYNTRA_CITY_SPOT);
export const STOPS_ENGINE = spotOpen(process.env.NEXT_PUBLIC_RYNTRA_CITY_STOPS);
