'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { TeamResponse, TeamsResponse } from '@/lib/api/v1/contract';
import { useLaunch } from '@/city/lib/launch/district';
import { engineCall } from '@/city/lib/launch/engine';
import { proveWallet } from '@/city/lib/trade/proof';
import { teamRightOf, teamRowsInto, teamsStateOf, type TeamFull, type TeamRight, type TeamsState } from './team-view';
import type { Connection, LaunchModel } from './useLaunchModel';

const TEAMS_PATH = '/api/v1/teams';
const TEAM_ID = /^[0-9a-f]{24}$/;

export type TeamPicked = Readonly<{ team: TeamFull; right: TeamRight; filled: number; left: number }>;

/**
 * The person's own teams on the Launch form, on TEAM-1's routes as every Ryntra client reads them: asked
 * once without a proof — a deployment that serves no teams answers so, and nothing is shown —, then, at the person's
 * tap, with one signed message that proves the wallet (no transaction). A team picked fills the split of the creator's
 * fees with its members — only the rows without a wallet, then the room left; what the person typed stays. Nothing here
 * builds, signs a transaction or launches.
 */
export function useTeams(m: LaunchModel) {
  const [state, setState] = useState<TeamsState>({ step: 'closed' });
  const [declined, setDeclined] = useState(false);
  const [picked, setPicked] = useState<TeamPicked | null>(null);
  const asked = useRef<string | null>(null);
  const connection: Connection | null = m.connection;

  const read = useCallback(async () => {
    const answer = await engineCall(fetch)<TeamsResponse>(TEAMS_PATH);
    setState(teamsStateOf(answer));
  }, []);

  // Once per wallet: whether teams are served here, and — where this wallet already proved itself — its teams.
  useEffect(() => {
    const key = connection?.address ?? null;
    if (!m.teamOpen || key === null || asked.current === key) return;
    asked.current = key;
    setPicked(null);
    void read();
  }, [m.teamOpen, connection?.address, read]);

  /** The tap that shows the teams: the wallet signs one message to prove itself, then the teams are read. */
  const show = useCallback(async () => {
    if (!connection) return;
    setDeclined(false);
    setState({ step: 'reading' });
    const proof = await proveWallet(connection);
    if (!proof.ok) {
      setDeclined(proof.state === 'declined');
      setState(proof.state === 'declined' ? { step: 'ask' } : { step: 'failed' });
      return;
    }
    await read();
  }, [connection, read]);

  /** A team picked: read whole for its members and the person's rights in it, then its members fill the split's empty rows. */
  const pick = useCallback(
    async (id: string) => {
      if (!connection || !TEAM_ID.test(id)) return;
      const answer = await engineCall(fetch)<TeamResponse>(`${TEAMS_PATH}/${id}`);
      if (!answer.ok) {
        setState({ step: 'failed' });
        return;
      }
      const team = answer.data.team;
      // The rows as they stand now — she may have typed while the team was read — and never one of hers replaced.
      const { rows, filled, left } = teamRowsInto(useLaunch.getState().shares, team, connection.address);
      setPicked({ team, right: teamRightOf(team), filled, left });
      if (filled) m.setTeam(rows);
    },
    [connection, m],
  );

  return { state, declined, picked, show, pick };
}
