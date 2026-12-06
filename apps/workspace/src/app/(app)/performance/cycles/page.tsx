import type { PerformanceCycleDto } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import {
  PERFORMANCE_CYCLE_STATUS_LABELS,
  PERFORMANCE_CYCLE_STATUS_TONES,
} from '@/components/people/labels/performance';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, Td, Th } from '@/components/ui/table';
import { section } from '@/app/(app)/settings/section';
import { SectionError } from '@/app/(app)/settings/ui';
import { listPerformanceCycles } from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

// Performance > Cycles (P7 unit H24): HR's list of review cycles. Only performance.manage sees it.

export const metadata: Metadata = { title: 'Review cycles · Business OS' };

/** The due date of the phase the cycle is in, or null. */
function phaseDue(cycle: PerformanceCycleDto): string | null {
  switch (cycle.status) {
    case 'self_review':
      return cycle.selfDue;
    case 'manager_review':
      return cycle.managerDue;
    case 'moderation':
      return cycle.releaseOn;
    default:
      return null;
  }
}

export default async function PerformanceCyclesPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession('/performance/cycles');
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'performance.manage')) notFound();
  const cycles = await section('view cycles', () => listPerformanceCycles(session));
  return (
    <PeopleHubLayout
      hub="performance"
      title="Performance"
      activeHref="/performance/cycles"
      viewer={viewer}
      actions={<LinkButton href="/performance/cycles/new">New cycle</LinkButton>}
    >
        {!cycles.ok ? (
          <SectionError message={cycles.message} />
        ) : cycles.data.length === 0 ? (
          <EmptyState title="No review cycles yet" headingLevel={3}>
            Create a cycle, choose who takes part, then open it.
          </EmptyState>
        ) : (
          <Table caption="Review cycles">
            <thead>
              <tr>
                <Th>Cycle</Th>
                <Th>Period</Th>
                <Th>Phase</Th>
                <Th align="end">Reviews</Th>
                <Th>Due</Th>
              </tr>
            </thead>
            <tbody>
              {cycles.data.map((c) => (
                <tr key={c.id}>
                  <Td>
                    <Link href={`/performance/cycles/${c.id}`}>{c.name}</Link>
                  </Td>
                  <Td>{`${c.periodStart} – ${c.periodEnd}`}</Td>
                  <Td>
                    <Badge tone={PERFORMANCE_CYCLE_STATUS_TONES[c.status]}>
                      {PERFORMANCE_CYCLE_STATUS_LABELS[c.status]}
                    </Badge>
                  </Td>
                  <Td align="end">{c.participants}</Td>
                  <Td>{phaseDue(c) ?? ''}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
    </PeopleHubLayout>
  );
}
