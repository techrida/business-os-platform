import type { PerformanceCycleDetailDto, PerformanceTemplateDto } from '@bos/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';

import {
  NEXT_PHASE_CONFIRM,
  PERFORMANCE_CYCLE_STATUS_LABELS,
  PERFORMANCE_CYCLE_STATUS_TONES,
  PERFORMANCE_REVIEW_STATUS_LABELS,
  templateVersionOptions,
} from '@/components/people/labels/performance';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { ConfirmSubmit, CycleForm } from '@/components/people/performance/cycle-form';
import { CycleParticipants } from '@/components/people/performance/cycle-participants';
import styles from '@/components/people/performance/performance-admin.module.css';
import { CycleProgress } from '@/components/people/performance/cycle-progress';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import type { EmployeeOption } from '@/components/ui/employee-picker';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { ApiError } from '@/lib/api';
import { listEmployees } from '@/lib/api-employees';
import { getPerformanceCycle, listPerformanceTemplates } from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import { hasGrant } from '@/lib/grants';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

import { moveCycleAction } from '../actions';

// One review cycle (P7 unit H24): its phase moves, details, participants and reviews.

export const metadata: Metadata = { title: 'Review cycle · Business OS' };

/** The cycle, or null when the API answers 404 (missing, or in another entity). */
async function cycleOrNull(
  ...args: Parameters<typeof getPerformanceCycle>
): Promise<PerformanceCycleDetailDto | null> {
  try {
    return await getPerformanceCycle(...args);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

async function employeeOptions(
  session: Awaited<ReturnType<typeof requireStaffSession>>,
): Promise<EmployeeOption[]> {
  const page = await listEmployees(session, { status: ['onboarding', 'active'], limit: 200 });
  return page.items.map((e) => ({
    id: e.id,
    name: e.displayName,
    employeeNo: e.employeeNo ?? '',
    positionTitle: e.positionTitle,
  }));
}

function MoveButtons({ cycle }: { cycle: PerformanceCycleDetailDto }) {
  const fields = (move: string) => ({
    id: cycle.id,
    expectedVersion: String(cycle.version),
    move,
  });
  const next = NEXT_PHASE_CONFIRM[cycle.status];
  switch (cycle.status) {
    case 'draft':
      return (
        <div className={styles.row}>
          <ConfirmSubmit
            action={moveCycleAction}
            fields={fields('open')}
            label="Open cycle"
            title="Open this cycle?"
            description="Each participant gets a review and is told to write their self-review."
            confirmLabel="Open cycle"
          />
          <ConfirmSubmit
            action={moveCycleAction}
            fields={fields('discard')}
            label="Discard"
            variant="secondary"
            title="Discard this cycle?"
            confirmLabel="Discard"
            destructive
          />
        </div>
      );
    case 'self_review':
    case 'manager_review':
    case 'moderation':
      return (
        <ConfirmSubmit
          action={moveCycleAction}
          fields={fields('advance')}
          label="Next phase"
          title={next ?? 'Move to the next phase?'}
          confirmLabel="Next phase"
        />
      );
    case 'released':
      return (
        <ConfirmSubmit
          action={moveCycleAction}
          fields={fields('close')}
          label="Close cycle"
          title="Close this cycle?"
          description="Every review must be final."
          confirmLabel="Close cycle"
        />
      );
    default:
      return null;
  }
}

function Summary({ cycle }: { cycle: PerformanceCycleDetailDto }) {
  const dues = [
    cycle.selfDue ? `Self-review due ${cycle.selfDue}` : null,
    cycle.managerDue ? `Manager review due ${cycle.managerDue}` : null,
    cycle.releaseOn ? `Release on ${cycle.releaseOn}` : null,
  ].filter((d) => d !== null);
  return (
    <p className={styles.row}>
      <Badge tone={PERFORMANCE_CYCLE_STATUS_TONES[cycle.status]}>
        {PERFORMANCE_CYCLE_STATUS_LABELS[cycle.status]}
      </Badge>
      <span>{`${cycle.periodStart} – ${cycle.periodEnd}`}</span>
      <span>{cycle.templateName}</span>
      {dues.map((d) => (
        <span key={d} className={styles.muted}>
          {d}
        </span>
      ))}
    </p>
  );
}

export default async function PerformanceCyclePage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await props.params;
  const session = await requireStaffSession(`/performance/cycles/${encodeURIComponent(id)}`);
  const viewer = await loadPeopleViewer(session);
  if (!hasGrant(viewer.grants, 'performance.manage')) notFound();
  if (!z.guid().safeParse(id).success) notFound();
  const { error } = await props.searchParams;
  const cycle = await cycleOrNull(session, id);
  if (cycle === null) notFound();
  const draft = cycle.status === 'draft';
  const [employees, templates] = draft
    ? await Promise.all([employeeOptions(session), listPerformanceTemplates(session)])
    : [[], [] as PerformanceTemplateDto[]];
  return (
    <PeopleHubLayout
      hub="performance"
      title={cycle.name}
      activeHref="/performance/cycles"
      viewer={viewer}
      actions={<MoveButtons cycle={cycle} />}
    >
      {error ? <p role="alert">{error}</p> : null}
      <Summary cycle={cycle} />
      {draft ? (
        <Panel title="Details">
          <CycleForm versions={templateVersionOptions(templates)} cycle={cycle} />
        </Panel>
      ) : null}
      <Panel title="Participants">
        <CycleParticipants cycle={cycle} employees={employees} />
      </Panel>
      {cycle.reviews.length > 0 ? (
        <Panel title="Reviews">
          <CycleProgress progress={cycle.progress} />
          <Table caption="Reviews">
            <thead>
              <tr>
                <Th>Employee</Th>
                <Th>Manager</Th>
                <Th>Status</Th>
                <Th>Due</Th>
                <Th align="end">
                  <span className="sr-only">Action</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {cycle.reviews.map((r) => (
                <tr key={r.id}>
                  <Td>{r.employee.displayName}</Td>
                  <Td>{r.manager?.displayName ?? 'No manager'}</Td>
                  <Td>{PERFORMANCE_REVIEW_STATUS_LABELS[r.status]}</Td>
                  <Td>{r.dueOn ?? ''}</Td>
                  <Td align="end">
                    <LinkButton
                      variant="secondary"
                      size="small"
                      href={`/performance/reviews/${encodeURIComponent(r.id)}`}
                    >
                      Open
                    </LinkButton>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      ) : null}
    </PeopleHubLayout>
  );
}
