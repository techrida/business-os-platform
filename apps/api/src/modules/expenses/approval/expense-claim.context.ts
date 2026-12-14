import type { ApprovalContext, ExpensePolicyFlag } from '@bos/contracts';
import {
  employees,
  expenseCategories,
  expenseClaimLines,
  expenseClaimReceipts,
  expenseClaims,
  scoped,
} from '@bos/db';
import { and, asc, eq, inArray } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { displayNameOf } from '../../employees/employees.rules';
import { fact, hrefFor, readableDocuments } from '../../approvals/context';
import type { ExpenseClaimDocumentPolicy } from '../expense-claim-document.policy';

const POLICY_FLAG_LABELS: Record<ExpensePolicyFlag, string> = {
  receipt_missing: 'Receipt missing',
  over_limit_block: 'Over the limit',
  over_limit_escalate: 'Over the limit: needs Management',
};

/** The live claim and clean receipts shown to someone who may read its approval request. */
export async function expenseClaimContext(
  q: Db,
  scope: TxScope,
  claimId: string,
  viewer: Principal,
  receipts: ExpenseClaimDocumentPolicy,
): Promise<ApprovalContext | null> {
  const [head] = await q
    .select({
      claim: expenseClaims,
      employeeUserId: employees.userId,
      legalName: employees.legalName,
      preferredName: employees.preferredName,
    })
    .from(expenseClaims)
    .innerJoin(
      employees,
      and(
        eq(employees.id, expenseClaims.employeeId),
        eq(employees.tenantId, expenseClaims.tenantId),
        eq(employees.organizationId, expenseClaims.organizationId),
      ),
    )
    .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, claimId)));
  if (!head) return null;

  const lines = await q
    .select({
      lineNo: expenseClaimLines.lineNo,
      expenseDate: expenseClaimLines.expenseDate,
      amountNpr: expenseClaimLines.amountNpr,
      merchant: expenseClaimLines.merchant,
      reimbursable: expenseClaimLines.reimbursable,
      policyFlags: expenseClaimLines.policyFlags,
      categoryName: expenseCategories.name,
      lineId: expenseClaimLines.id,
    })
    .from(expenseClaimLines)
    .innerJoin(
      expenseCategories,
      and(
        eq(expenseCategories.id, expenseClaimLines.categoryId),
        eq(expenseCategories.tenantId, expenseClaimLines.tenantId),
        eq(expenseCategories.organizationId, expenseClaimLines.organizationId),
      ),
    )
    .where(scoped(scope).where(expenseClaimLines, eq(expenseClaimLines.claimId, claimId)))
    .orderBy(asc(expenseClaimLines.lineNo));
  const receiptRows = lines.length
    ? await q
        .select({
          lineId: expenseClaimReceipts.lineId,
          documentId: expenseClaimReceipts.documentId,
        })
        .from(expenseClaimReceipts)
        .where(
          scoped(scope).where(
            expenseClaimReceipts,
            inArray(
              expenseClaimReceipts.lineId,
              lines.map((line) => line.lineId),
            ),
          ),
        )
        .orderBy(asc(expenseClaimReceipts.createdAt))
    : [];
  const documentIds = lines.flatMap((line) =>
    receiptRows
      .filter((receipt) => receipt.lineId === line.lineId)
      .map((receipt) => receipt.documentId),
  );
  const fields = [
    ...fact.text('employee', 'Employee', displayNameOf(head)),
    ...fact.text('purpose', 'Purpose', head.claim.purpose),
    ...fact.money('totalNpr', 'Total (NPR)', head.claim.totalNpr, 'NPR'),
    ...fact.money('payableNpr', 'Payable to the employee', head.claim.payableNpr, 'NPR'),
    ...fact.text('overPolicy', 'Over a policy limit', head.claim.overPolicy ? 'Yes' : null),
    ...fact.status(head.claim.status),
    ...lines
      .map((line) => {
        const flags = line.policyFlags.map((flag) => POLICY_FLAG_LABELS[flag]);
        const value = `${line.expenseDate} · ${line.categoryName} · NPR ${line.amountNpr}${line.merchant ? ` · ${line.merchant}` : ''}${line.reimbursable ? '' : ' · paid by the company'}${flags.length ? ` · ${flags.join(', ')}` : ''}`;
        return fact.text(`line${line.lineNo}`, `Line ${line.lineNo}`, value);
      })
      .flat(),
  ];

  return {
    title: `Expense claim ${head.claim.number}`,
    fields,
    documents: await readableDocuments(q, scope, viewer, documentIds, [receipts]),
    href: hrefFor(viewer, `/expenses/claims/${head.claim.id}`, 'expense.read', {
      ...scope,
      ownerUserId: head.employeeUserId,
    }),
  };
}
