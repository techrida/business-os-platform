'use client';

import type { PortalDisplay, PortalProjectMilestone } from '@bos/contracts';
import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { displayFormat } from '@/lib/display';

import { MilestoneSignoffDialog } from './milestone-signoff-dialog';
import s from './project.module.css';

const statuses = {
  planned: ['Planned', 'neutral'],
  in_progress: ['In progress', 'info'],
  delivered: ['Delivered', 'info'],
  accepted: ['Accepted', 'success'],
  cancelled: ['Cancelled', 'neutral'],
  pending: ['Pending', 'neutral'],
  rejected: ['Rejected', 'error'],
} as const;

function Status({ status }: { status: keyof typeof statuses }) {
  const [label, tone] = statuses[status];
  return <Badge tone={tone}>{label}</Badge>;
}

export function ProjectMilestones({
  projectId,
  projectName,
  milestones,
  display,
  completed,
  canSignOff,
  onSignedOff,
}: {
  projectId: string;
  projectName: string;
  milestones: PortalProjectMilestone[];
  display: PortalDisplay;
  completed: boolean;
  canSignOff: boolean;
  onSignedOff: (item: PortalProjectMilestone) => void;
}) {
  const [selected, setSelected] = useState<string>();
  // Closed for good once its grant goes: a later refresh that restores the grant does not reopen it, empty.
  if (selected !== undefined && !(canSignOff && !completed)) setSelected(undefined);
  const milestone = milestones.find((item) => item.id === selected);
  return (
    <div className={s.stack}>
      <h2>Milestones</h2>
      {!milestones.length && <EmptyState headingLevel={3} title="No milestones yet" />}
      {milestones.map((item) => (
        <Card as="article" key={item.id} className={s.record}>
          <div className={s.heading}>
            <h3>{item.title}</h3>
            <Status status={item.status} />
          </div>
          <p className={s.secondary}>
            {item.dueDate ? (
              <>
                Due <time dateTime={item.dueDate}>{displayFormat(display).day(item.dueDate)}</time>
              </>
            ) : (
              'No due date'
            )}
          </p>
          {!!item.deliverables.length && (
            <ul aria-label="Deliverables" className={s.deliverables}>
              {item.deliverables.map((d) => (
                <li key={d.id}>
                  <span>{d.title}</span>
                  <Status status={d.status} />
                </li>
              ))}
            </ul>
          )}
          {!completed &&
            canSignOff &&
            item.requiresCustomerSignOff &&
            item.status !== 'accepted' &&
            item.status !== 'cancelled' && (
              <div>
                <Button size="small" onClick={() => setSelected(item.id)}>
                  Sign off
                </Button>
              </div>
            )}
        </Card>
      ))}
      {milestone && (
        <MilestoneSignoffDialog
          open
          projectId={projectId}
          projectName={projectName}
          milestone={milestone}
          onClose={() => setSelected(undefined)}
          onSignedOff={onSignedOff}
        />
      )}
    </div>
  );
}
