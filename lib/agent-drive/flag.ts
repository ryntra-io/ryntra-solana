/**
 * The drive's two switches, each the emergency stop alone: `RYNTRA_AGENT_DRIVE` (server,
 * `./drive.server.ts`) lets it tell the agent's moves and its week; `NEXT_PUBLIC_RYNTRA_AGENT_DRIVE` shows the week and the
 * person's notification settings in her bots. Only `closed` (or the old `off`) shuts one; unset, empty or anything else is
 * open. The agent's page and a card's page answer whenever the terminal does: a note or a post links there only once the
 * drive has told something.
 */

/** Open unless the deployment says `closed` — or `off`, the word the server's switch used to close with. */
export const driveOpen = (value: string | undefined): boolean => {
  const said = value?.trim().toLowerCase();
  return said !== "closed" && said !== "off";
};

export const DRIVE_OPEN = driveOpen(process.env.NEXT_PUBLIC_RYNTRA_AGENT_DRIVE);
