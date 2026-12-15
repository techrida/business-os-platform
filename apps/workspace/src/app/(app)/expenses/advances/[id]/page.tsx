import type { TravelAdvanceDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AdvanceActions } from '@/components/people/expenses/advance-actions';
import { AdvanceForm } from '@/components/people/expenses/advance-form';
import { AdvanceLedger } from '@/components/people/expenses/advance-ledger';
import styles from '@/components/people/expenses/expenses.module.css';
import { EXPENSE_CLAIM_STATUS_LABELS } from '@/components/people/labels/expenses';
import {
  ADVANCE_HANDOFF_WAIT_LABELS,
  TRAVEL_ADVANCE_STATUS_LABELS,
  TRAVEL_ADVANCE_STATUS_TONES,
} from '@/components/people/labels/expenses-advances';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList } from '@/components/ui/panel';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { Table, Td, Th } from '@/components/ui/table';
import { ApiError } from '@/lib/api';
import { getSetting, type SettingCurrent } from '@/lib/api-admin';
import { getTravelAdvance } from '@/lib/api-expenses';
import { listCostCenters } from '@/lib/api-procurement';
import { listProjects } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { getMeOrNull } from '@/lib/live-permissions';
import { loadRecordApproval } from '@/lib/record-approval.server';

import { nprText } from '@/components/people/labels/expenses';
import { section } from '../../../settings/section';
import { SectionError } from '../../../settings/ui';

export const metadata: Metadata = { title: 'Travel advance · Business OS' };

const EDITABLE: ReadonlySet<TravelAdvanceDto['status']> = new Set(['draft', 'returned']);

function settingDays(setting: SettingCurrent): number | null {
  const value = setting.value;
  const numeric =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isInteger(numeric) && numeric >= 1 && numeric <= 365 ? numeric : null;
}

export default async function TravelAdvancePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/expenses/advances/${id}`);
  let advance: TravelAdvanceDto;
  try {
    advance = await getTravelAdvance(session, id);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
  const [grants, me] = await Promise.all([getGrants(session), getMeOrNull(session.accessToken)]);
  const isEmployee = advance.employee.userId === me?.id;
  const canClaim = isEmployee && hasGrant(grants, 'expense.claim');
  const canRecover = hasGrant(grants, 'expense.advance.recover');
  const title = `Travel advance ${advance.number}`;
  const actions = (
    <AdvanceActions
      advance={advance}
      canClaim={canClaim}
      canRecover={canRecover}
      today={kathmanduDateString(new Date())}
    />
  );
  const approval = advance.approvalRequestId
    ? await loadRecordApproval(session, advance.approvalRequestId)
    : null;

  if (canClaim && EDITABLE.has(advance.status)) {
    const [costCenters, projects, setting] = await Promise.all([
      section('view cost centres', () =>
        listCostCenters(session).then((all) =>
          all
            .filter((center) => center.active)
            .map(({ id: centerId, name }) => ({ id: centerId, name })),
        ),
      ),
      section('view projects', () =>
        listProjects(session).then((page) =>
          page.items.map(({ id: projectId, name }) => ({ id: projectId, name })),
        ),
      ),
      section('view the advance settlement period', () =>
        getSetting(session, 'expense.advance.settlement_days'),
      ),
    ]);
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ href: '/expenses/advances', label: 'Advances' }, { label: title }]} />
        <PageHeader title={title} actions={actions} />
        {!costCenters.ok ? <SectionError message={costCenters.message} /> : null}
        {!projects.ok ? <SectionError message={projects.message} /> : null}
        {costCenters.ok ? (
          <AdvanceForm
            advance={advance}
            costCenters={costCenters.data}
            projects={projects.ok ? projects.data : []}
            today={kathmanduDateString(new Date())}
            settlementDays={setting.ok ? settingDays(setting.data) : undefined}
          />
        ) : null}
        {approval ? (
          <RecordApprovalPanel
            approval={approval.approval}
            canDecide={approval.canDecide}
            idempotencyKey={randomUUID()}
            reloadHref={`/expenses/advances/${advance.id}`}
          />
        ) : null}
      </Page>
    );
  }

  const amount = `${advance.currency} ${advance.amount}${advance.currency === 'NPR' ? '' : ` (NPR ${advance.amountNpr})`}`;
  return (
    <Page width="narrow">
      <Breadcrumb items={[{ href: '/expenses/advances', label: 'Advances' }, { label: title }]} />
      <PageHeader
        title={title}
        status={
          <Badge tone={TRAVEL_ADVANCE_STATUS_TONES[advance.status]}>
            {TRAVEL_ADVANCE_STATUS_LABELS[advance.status]}
          </Badge>
        }
        actions={actions}
      />
      <div className={styles.flags}>
        {advance.overdue ? <Badge tone="error">Overdue</Badge> : null}
        {advance.openHandoffKinds.map((kind) =>
          kind in ADVANCE_HANDOFF_WAIT_LABELS ? (
            <Badge key={kind} tone="info">
              {ADVANCE_HANDOFF_WAIT_LABELS[kind as keyof typeof ADVANCE_HANDOFF_WAIT_LABELS]}
            </Badge>
          ) : null,
        )}
      </div>
      <FactList
        facts={[
          { key: 'employee', label: 'Employee', value: advance.employee.displayName },
          { key: 'purpose', label: 'Purpose', value: advance.purpose, wide: true },
          { key: 'destination', label: 'Destination', value: advance.destination },
          { key: 'trip', label: 'Trip', value: `${advance.tripStart} to ${advance.tripEnd}` },
          { key: 'amount', label: 'Amount', value: amount },
          { key: 'outstanding', label: 'Outstanding', value: nprText(advance.outstandingNpr) },
          {
            key: 'settle-by',
            label: 'Settle by',
            value: advance.settlementDueDate ?? 'Set when submitted',
          },
        ]}
      />
      <AdvanceLedger entries={advance.entries} outstandingNpr={advance.outstandingNpr} />
      {advance.claims.length === 0 ? (
        <p>No claim settles this advance yet.</p>
      ) : (
        <Table caption="Claims" minWidth={640}>
          <thead>
            <tr>
              <Th>Number</Th>
              <Th>Status</Th>
              <Th align="end">Reimbursable (NPR)</Th>
            </tr>
          </thead>
          <tbody>
            {advance.claims.map((claim) => (
              <tr key={claim.id}>
                <Td>
                  <Link href={`/expenses/claims/${claim.id}`}>{claim.number}</Link>
                </Td>
                <Td>{EXPENSE_CLAIM_STATUS_LABELS[claim.status]}</Td>
                <Td align="end">{nprText(claim.reimbursableNpr)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {approval ? (
        <RecordApprovalPanel
          approval={approval.approval}
          canDecide={approval.canDecide}
          idempotencyKey={randomUUID()}
          reloadHref={`/expenses/advances/${advance.id}`}
        />
      ) : null}
    </Page>
  );
}
