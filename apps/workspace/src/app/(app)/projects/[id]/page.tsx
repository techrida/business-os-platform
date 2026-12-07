import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireStaffSession } from '@/lib/bff';
import { getProject } from '@/lib/api-projects';
import { getSalesOrder } from '@/lib/api-billing';
import { getNumberSystems } from '@/lib/display-settings';
import { BillTimeDialog } from '@/components/ui/bill-time-dialog/bill-time-dialog';
import { kathmanduToday } from '@/components/p2/quotations/expiry';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { ApiError } from '@/lib/api';
import { Panel, FactList, type Fact } from '@/components/ui/panel';
import { Alert } from '@/components/ui/alert';
import { RecordComments } from '@/components/ui/record-comments/record-comments';
import { projectPeople } from '../_lib/directory';
import { money } from '@/lib/kernel-format';
import { Lifecycle } from './_components/lifecycle';
import { PlanEditor } from './_components/plan-editor';
import styles from '../_components/projects.module.css';

export default async function ProjectOverview({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/projects/${id}`);
  const [project, grants, me, people] = await Promise.all([
    getProject(session, id).catch((err) => {
      if (err instanceof ApiError && err.status === 404) notFound();
      throw err;
    }),
    getGrants(session),
    getMeOrNull(session.accessToken),
    projectPeople(session).catch(() => null),
  ]);
  const order = project.salesOrderId
    ? await getSalesOrder(session, project.salesOrderId).catch(() => null)
    : null;
  const billTime =
    order?.order.billingMode === 'time_material' &&
    order.order.status === 'confirmed' &&
    order.can?.draftInvoice === true;
  const numberSystems = billTime ? await getNumberSystems() : undefined;
  const write = hasGrant(grants, 'project.write');
  const facts: Fact[] = [
    {
      key: 'value',
      label: 'Contract Value',
      value: money(project.contractValue, project.currency),
    },
    {
      key: 'origin',
      label: 'Origin',
      value:
        project.origin === 'handover' && project.handoverId ? (
          <Link href={`/handovers/${project.handoverId}`}>Handover</Link>
        ) : (
          'Manual'
        ),
    },
    { key: 'start', label: 'Planned Start', value: project.plannedStart ?? 'Not set' },
    { key: 'end', label: 'Planned End', value: project.plannedEnd ?? 'Not set' },
    { key: 'version', label: 'Plan Version', value: project.planVersion },
    {
      key: 'manager',
      label: 'Project Manager',
      value: people?.find((p) => p.id === project.projectManagerUserId)?.name ?? 'Name unavailable',
    },
  ];
  if (project.budgetCostNpr !== undefined)
    facts.push({ key: 'budget', label: 'Budget Cost', value: money(project.budgetCostNpr, 'NPR') });
  if (project.actualCostNpr !== undefined)
    facts.push({ key: 'actual', label: 'Actual Cost', value: money(project.actualCostNpr, 'NPR') });
  if (project.marginPct !== undefined)
    facts.push({ key: 'margin', label: 'Margin', value: `${project.marginPct}%` });
  return (
    <div className={styles.stack}>
      <Lifecycle
        project={project}
        isAssignedPm={me?.id === project.projectManagerUserId}
        people={people ?? []}
        permissions={{
          write,
          activate: hasGrant(grants, 'project.activate'),
          hold: hasGrant(grants, 'project.hold'),
          reassign:
            session.roles.some((r) => ['founder', 'management', 'pmo'].includes(r)) &&
            hasGrant(grants, 'project.reassign_pm'),
          close: hasGrant(grants, 'project.close'),
        }}
      />
      {!people && <Alert tone="warning">Staff names and choices could not be loaded.</Alert>}
      <Panel title="Key Facts & Financials">
        <FactList facts={facts} />
      </Panel>
      {billTime && numberSystems && (
        <BillTimeDialog
          salesOrderId={order.order.id}
          projectId={project.id}
          currency={order.order.currency}
          numberSystems={numberSystems}
          today={kathmanduToday()}
        />
      )}
      <PlanEditor key={project.version} project={project} mayWrite={write} people={people ?? []} />
      <RecordComments subjectType="project" subjectId={id} />
    </div>
  );
}
