import type { MyTeamDto } from '@bos/contracts';

import { LinkButton } from '@/components/ui/button';
import { Panel } from '@/components/ui/panel';

/** A manager's view of their direct reports today: who is away and how many decisions wait for them. */
export function MyTeamBlock({ team }: { team: MyTeamDto }): React.JSX.Element {
  return (
    <Panel title="My team">
      <h3>Away today</h3>
      {team.awayToday.length === 0 ? (
        <p>Nobody is away today.</p>
      ) : (
        <ul>
          {team.awayToday.map((row) => (
            <li key={row.employee.id}>{`${row.employee.displayName} · ${row.label}`}</li>
          ))}
        </ul>
      )}
      <h3>Waiting for your decision</h3>
      <p>{team.approvalsWaiting}</p>
      {team.approvalsWaiting > 0 ? (
        <LinkButton variant="secondary" size="small" href="/inbox">
          Open inbox
        </LinkButton>
      ) : null}
    </Panel>
  );
}
