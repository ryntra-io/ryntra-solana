/**
 * The city's own address tests read the redirects as they stand with the terminal shut — its emergency stop, the
 * only state in which the old addresses lead into the city. The terminal is open by default;
 * its own redirects are `terminal/shell/shelves.test.mjs`'s. Imported first, before `next.config.ts` reads the switch.
 */
process.env.NEXT_PUBLIC_RYNTRA_TERMINAL ??= "closed";
