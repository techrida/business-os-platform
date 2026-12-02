import type { PortalDisplay, PortalProjectSummary } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { displayFormat } from '@/lib/display';

import styles from './project-summary.module.css';

type Status = PortalProjectSummary['status'];

export const projectStatus = {
  planned: { label: 'Planned', tone: 'neutral' },
  in_progress: { label: 'In progress', tone: 'info' },
  on_hold: { label: 'On hold', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
} as const satisfies Record<Status, { label: string; tone: string }>;

export function ProjectStatusBadge({ status }: { status: Status }) {
  const { label, tone } = projectStatus[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function ProjectFacts({
  project,
  display,
}: {
  project: PortalProjectSummary;
  display: PortalDisplay;
}) {
  const { day } = displayFormat(display);
  return (
    <dl className={styles.facts}>
      <div>
        <dt>Project manager</dt>
        <dd>{project.projectManagerName}</dd>
      </div>
      <div>
        <dt>Start date</dt>
        <dd>{project.plannedStart ? day(project.plannedStart) : 'Not set'}</dd>
      </div>
      <div>
        <dt>Target end</dt>
        <dd>{project.plannedEnd ? day(project.plannedEnd) : 'Not set'}</dd>
      </div>
      <div>
        <dt>Progress</dt>
        <dd className={styles.progress}>
          <progress
            value={project.progressPct}
            max={100}
            aria-label={`Progress for ${project.name}`}
          />
          <span>{project.progressPct}%</span>
        </dd>
      </div>
    </dl>
  );
}
