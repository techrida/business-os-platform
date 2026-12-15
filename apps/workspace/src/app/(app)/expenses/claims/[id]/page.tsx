import type { ExpenseClaimDto } from '@bos/contracts';
import { formatMoney, kathmanduDateString } from '@bos/locale';
import { randomUUID } from 'node:crypto';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CancelClaimButton, ClaimForm } from '@/components/people/expenses/claim-form';
import { ClaimAdvanceLink } from '@/components/people/expenses/advance-actions';
import { ClaimTotals } from '@/components/people/expenses/claim-totals';
import { EXPENSE_HANDOFF_STATUS_LABELS } from '@/components/people/labels/expenses';
import styles from '@/components/people/expenses/expenses.module.css';
import {
  EXPENSE_CLAIM_STATUS_LABELS,
  EXPENSE_CLAIM_STATUS_TONES,
  EXPENSE_PAYMENT_METHOD_LABELS,
  EXPENSE_POLICY_FLAG_LABELS,
  nprText,
} from '@/components/people/labels/expenses';
import { Badge } from '@/components/ui/badge';
import { Page, PageHeader } from '@/components/ui/page';
import { Table, Td, Th } from '@/components/ui/table';
import { RecordApprovalPanel } from '@/components/ui/record-approval-panel';
import { ApiError } from '@/lib/api';
import { getExpenseClaim, listExpenseCategories, listTravelAdvances } from '@/lib/api-expenses';
import { listCostCenters } from '@/lib/api-procurement';
import { listProjects } from '@/lib/api-projects';
import { requireStaffSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { loadRecordApproval } from '@/lib/record-approval.server';

export const metadata: Metadata = { title: 'Expense claim · Business OS' };

const EDITABLE: ReadonlySet<ExpenseClaimDto['status']> = new Set(['draft', 'returned']);

export default async function ExpenseClaimPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireStaffSession(`/expenses/claims/${id}`);
  let claim: ExpenseClaimDto;
  try {
    claim = await getExpenseClaim(session, id);
  } catch (error) {
    // 400: not an id at all; 404: no such claim, or one the caller may not read.
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) notFound();
    throw error;
  }
  const canClaim = hasGrant(await getGrants(session), 'expense.claim');
  const title = `Expense claim ${claim.number}`;
  const approval =
    claim.approvalRequestId !== null
      ? await loadRecordApproval(session, claim.approvalRequestId)
      : null;

  if (canClaim && EDITABLE.has(claim.status)) {
    const [categories, costCenters, projects, advances] = await Promise.all([
      listExpenseCategories(session).then((all) => all.filter((c) => c.status === 'active')),
      listCostCenters(session).then((all) => all.filter((c) => c.active)),
      listProjects(session)
        .then((page) => page.items.map((p) => ({ id: p.id, name: p.name })))
        .catch(() => []),
      listTravelAdvances(session, { view: 'mine', status: ['disbursed'], limit: 100 })
        .then((page) => page.items)
        .catch(() => []),
    ]);
    return (
      <ClaimForm
        claim={claim}
        categories={categories}
        costCenters={costCenters}
        projects={projects}
        today={kathmanduDateString(new Date())}
        layout={{ title, backHref: '/expenses', primaryLabel: 'Submit' }}
        approvalPanel={
          <>
            <ClaimAdvanceLink
              claimId={claim.id}
              expectedVersion={claim.version}
              advanceId={claim.advanceId}
              advanceNumber={claim.advanceNumber}
              advances={advances}
            />
            {approval ? (
              <RecordApprovalPanel
                approval={approval.approval}
                canDecide={approval.canDecide}
                idempotencyKey={randomUUID()}
                reloadHref={`/expenses/claims/${claim.id}`}
              />
            ) : null}
          </>
        }
      />
    );
  }

  return (
    <Page width="narrow">
      <PageHeader
        title={title}
        status={
          <Badge tone={EXPENSE_CLAIM_STATUS_TONES[claim.status]}>
            {EXPENSE_CLAIM_STATUS_LABELS[claim.status]}
          </Badge>
        }
        actions={
          canClaim && claim.status === 'submitted' ? (
            <CancelClaimButton id={claim.id} version={claim.version} />
          ) : undefined
        }
      />
      <dl className={styles.facts}>
        <dt>Purpose</dt>
        <dd>{claim.purpose}</dd>
        <dt>Employee</dt>
        <dd>{claim.employee.displayName}</dd>
        {claim.advanceNumber && claim.advanceId ? (
          <>
            <dt>Advance</dt>
            <dd>
              <Link href={`/expenses/advances/${claim.advanceId}`}>{claim.advanceNumber}</Link>
            </dd>
          </>
        ) : null}
        {claim.paidAt ? (
          <>
            <dt>Paid</dt>
            <dd>{`Paid on ${kathmanduDateString(new Date(claim.paidAt))}`}</dd>
          </>
        ) : null}
      </dl>
      <Table caption="Lines" minWidth={640}>
        <thead>
          <tr>
            <Th>Date</Th>
            <Th>Category</Th>
            <Th>Paid by</Th>
            <Th align="end">Amount</Th>
            <Th align="end">Total (NPR)</Th>
            <Th>Receipt</Th>
          </tr>
        </thead>
        <tbody>
          {claim.lines.map((line) => (
            <tr key={line.id}>
              <Td>{line.expenseDate}</Td>
              <Td>
                {line.categoryName}
                {line.policyFlags.length > 0 ? (
                  <span className={styles.flags}>
                    {line.policyFlags.map((flag) => (
                      <Badge key={flag} tone={flag === 'over_limit_block' ? 'error' : 'warning'}>
                        {EXPENSE_POLICY_FLAG_LABELS[flag]}
                      </Badge>
                    ))}
                  </span>
                ) : null}
              </Td>
              <Td>{EXPENSE_PAYMENT_METHOD_LABELS[line.paymentMethod]}</Td>
              <Td align="end">{formatMoney(line.amount, line.currency)}</Td>
              <Td align="end">{nprText(line.amountNpr)}</Td>
              <Td>{line.receiptDocumentIds.length > 0 ? 'Yes' : ''}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      <ClaimTotals
        totalNpr={claim.totalNpr}
        reimbursableNpr={claim.reimbursableNpr}
        advanceAppliedNpr={claim.advanceAppliedNpr}
        payableNpr={claim.payableNpr}
      />
      {claim.status === 'approved' || claim.status === 'paid' ? (
        claim.handoffStatus !== null ? (
          <p>Payment: {EXPENSE_HANDOFF_STATUS_LABELS[claim.handoffStatus]}</p>
        ) : null
      ) : null}
      {approval ? (
        <RecordApprovalPanel
          approval={approval.approval}
          canDecide={approval.canDecide}
          idempotencyKey={randomUUID()}
          reloadHref={`/expenses/claims/${claim.id}`}
        />
      ) : null}
    </Page>
  );
}
