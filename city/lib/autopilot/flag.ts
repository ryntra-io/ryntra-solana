/**
 * The deployment's switch for the agent on its word: the command line and «Ask Ryntra» read «trade 1 SOL a
 * day» or «launch me a token» into the agent's card. Mainnet by default:
 * `NEXT_PUBLIC_RYNTRA_CITY_AUTOPILOT=closed` (or `off`) is the emergency stop — the line reads every sentence as before —
 * and `devnet` keeps a rehearsal. Its trading rides on the mandate's own switches (`NEXT_PUBLIC_RYNTRA_CITY_MANDATE`
 * here, `RYNTRA_AGENT_MANDATE` on the server) and its launches on the launch district's.
 */
export type AutopilotNetwork = 'devnet' | 'mainnet';

export function autopilotNetwork(value: string | undefined): AutopilotNetwork | null {
  const said = value?.trim().toLowerCase();
  if (said === 'closed' || said === 'off') return null;
  return said === 'devnet' ? 'devnet' : 'mainnet';
}

export const AUTOPILOT_NET: AutopilotNetwork | null = autopilotNetwork(process.env.NEXT_PUBLIC_RYNTRA_CITY_AUTOPILOT);
