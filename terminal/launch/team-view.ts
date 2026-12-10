import type { TeamResponse, TeamsResponse } from '../../lib/api/v1/contract.ts';
import { SITE_ORIGIN } from '../../lib/product/app-address.ts';
import { SHARE_MAX_OTHERS, nextRow, type ShareRow } from '../../city/lib/launch/share.ts';
import { coinLink } from '../../city/lib/share/coin-link.ts';
import { postToXUrl } from '../../city/lib/trade/card.ts';
import type { Answer } from '../../city/lib/launch/engine.ts';

/**
 * The team on the Launch form: a coin launched with a team of TEAM-1 — the person's own teams, as the
 * engine reads them for the proven wallet (`GET /api/v1/teams`, `GET /api/v1/teams/{id}`) — and the team invited
 * through X. A team's members fill the split of the creator's fees (`city/lib/launch/share.ts`), each at the
 * split's own first part; the person changes any part before the signature. Who signs is said as it is: this form's
 * launch is signed by the person's own wallet; signing for the team's treasury is the team's right, read from its
 * matrix (`decideTeamPermission` on the server: a high right only as a proposal on the team's Squads treasury).
 *
 * Pure: the screen and the tests read it as it is.
 */

export type TeamSummary = TeamsResponse['teams'][number];
export type TeamFull = TeamResponse['team'];

/**
 * Where the person's teams are: `closed` — teams are not served here (nothing is shown); `ask` — served, and the wallet
 * proves itself once to read them; `none` — proven, in no team; `listed` — the teams to pick from; `failed` — not read.
 */
export type TeamsState =
  | Readonly<{ step: 'closed' }>
  | Readonly<{ step: 'ask' }>
  | Readonly<{ step: 'reading' }>
  | Readonly<{ step: 'none' }>
  | Readonly<{ step: 'failed' }>
  | Readonly<{ step: 'listed'; teams: readonly TeamSummary[] }>;

/** The engine's answer about the person's teams as the form reads it: only teams the wallet is an active member of. */
export function teamsStateOf(answer: Answer<TeamsResponse>): TeamsState {
  if (!answer.ok) {
    if (answer.code === 'CAPABILITY_UNAVAILABLE' || answer.code === 'NOT_FOUND') return { step: 'closed' };
    if (answer.code === 'UNAUTHORIZED') return { step: 'ask' };
    return { step: 'failed' };
  }
  const teams = answer.data.teams.filter((team) => team.status === 'ACTIVE');
  return teams.length ? { step: 'listed', teams } : { step: 'none' };
}

/**
 * The split a team fills: its active members but the person, at most the four the split takes, each at the split's
 * own first part (`nextRow`) — the person sets every part before the signature. `left` — members the split cannot hold.
 */
export function teamRowsOf(team: Pick<TeamFull, 'members'>, me: string): Readonly<{ rows: readonly ShareRow[]; left: number }> {
  const { rows, left } = teamRowsInto([], team, me);
  return { rows, left };
}

/**
 * A team picked over the split the person already has: what she typed stays as she typed it — every wallet and its
 * part — and the team's members take only the rows without a wallet (at the part typed there), then new rows while the
 * split has room, each at its own first part. `filled` — members placed; `left` — members the split cannot hold now.
 */
export function teamRowsInto(current: readonly ShareRow[], team: Pick<TeamFull, 'members'>, me: string): Readonly<{ rows: readonly ShareRow[]; filled: number; left: number }> {
  const typed = new Set(current.map((row) => row.address.trim()).filter(Boolean));
  const others = (team.members ?? []).filter((member) => member.status === 'ACTIVE' && member.wallet !== me && !typed.has(member.wallet)).map((member) => member.wallet);
  const waiting = [...new Set(others)];
  const placed = waiting.length;
  const rows: ShareRow[] = current.map((row) => (row.address.trim() === '' && waiting.length ? { ...row, address: waiting.shift()! } : row));
  while (waiting.length && rows.length < SHARE_MAX_OTHERS) rows.push({ ...nextRow(rows), address: waiting.shift()! });
  return { rows, filled: placed - waiting.length, left: waiting.length };
}

/**
 * What the person may do for the team's own launch, by the team's matrix: `treasury` — sign and deploy for the team
 * only as a proposal on its Squads treasury (the high rights' one way); `none` — the role does not hold them. The coin on
 * this form is signed by the person's own wallet either way.
 */
export type TeamRight = 'treasury' | 'none';

export function teamRightOf(team: Pick<TeamFull, 'you' | 'treasury'>): TeamRight {
  const grants = team.you.grants;
  const holds = (permission: 'sign' | 'deploy') => grants[permission] === 'MULTISIG' || grants[permission] === 'ALLOW';
  return team.treasury !== null && holds('sign') && holds('deploy') ? 'treasury' : 'none';
}

/** An address as a person reads it: the first four and the last four. */
export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

/* ------------------------------------------------------------------ X */

/** The Launch shelf's own page, where the invited teammate lands. */
export const LAUNCH_PAGE = `${SITE_ORIGIN}/launch`;

/** The post that invites teammates, opened in X for the person to send: the words, and the Launch page as its link. */
export function teamInviteUrl(text: string): string {
  return postToXUrl({ text, url: LAUNCH_PAGE });
}

/** The post after the launch: the words, and the coin's own link — X shows the coin's card from it. */
export function coinPostUrl(text: string, mint: string): string {
  return postToXUrl({ text, url: coinLink(mint) });
}
