import { ExpenseApprovalSnapshotSchema } from '@bos/contracts';
import { expenseCategories, expenseClaimLines, expenseClaims, scoped } from '@bos/db';
import { parseDecimal } from '@bos/money-rules';
import { Inject, Injectable, Optional, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { kathmanduDay } from '../../receivables/receivables.rules';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { EXPENSE_CLAIM_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { LedgerService } from '../../ledger/ledger.service';
import type { ClaimRow } from '../expense-claims.service';
import { ExpenseHandoffsService } from '../handoffs/expense-handoffs.service';
import { AdvancesService } from '../advances/travel-advances.service';
import { EXPENSES_CLOCK } from '../expenses.tokens';
import { expenseFactsOf, claimPostingEvent } from './expense-approval.rules';

@Injectable()
export class ExpenseApprovalService {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly settings: SettingsService,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly ledger: LedgerService,
    private readonly handoffs: ExpenseHandoffsService,
    @Optional() @Inject(EXPENSES_CLOCK) private readonly clock: () => Date = () => new Date(),
    @Optional() private readonly advances?: AdvancesService,
  ) {}

  async submitForApproval(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    claim: ClaimRow,
    employeeUserId: string | null,
  ): Promise<string> {
    const today = kathmanduDay(this.clock());
    const line = await this.reporting.lineManagerFor(tx, scope, claim.employeeId, today);
    const facts = expenseFactsOf({
      totalNpr: claim.totalNpr,
      overPolicy: claim.overPolicy,
      lineManagerUserId: line.userId,
      bands: {
        managementNpr: await this.settings.get(scope, 'expense.band.management_npr'),
        founderNpr: await this.settings.get(scope, 'expense.band.founder_npr'),
      },
    });
    const employee = await this.employees.getEmployeeRef(tx, scope, claim.employeeId);
    const lines = await tx
      .select({ amountNpr: expenseClaimLines.amountNpr, categoryName: expenseCategories.name })
      .from(expenseClaimLines)
      .innerJoin(
        expenseCategories,
        and(
          eq(expenseCategories.id, expenseClaimLines.categoryId),
          eq(expenseCategories.tenantId, expenseClaimLines.tenantId),
          eq(expenseCategories.organizationId, expenseClaimLines.organizationId),
        ),
      )
      .where(scoped(scope).where(expenseClaimLines, eq(expenseClaimLines.claimId, claim.id)))
      .orderBy(asc(expenseClaimLines.lineNo));
    const snapshot = ExpenseApprovalSnapshotSchema.parse({
      employeeName: employee.displayName,
      purpose: claim.purpose,
      totalNpr: claim.totalNpr,
      payableNpr: claim.payableNpr,
      lines: lines.map(({ categoryName, amountNpr }) => ({ categoryName, amountNpr })),
    });
    const sodUserIds = [
      ...new Set(
        [employeeUserId, claim.filedBy, principal.userId].filter((id): id is string => id !== null),
      ),
    ];
    const request = await this.approvals.submit(tx, {
      documentType: EXPENSE_CLAIM_DOCUMENT_TYPE,
      documentId: claim.id,
      documentNumber: claim.number,
      title: `Expense claim ${claim.number}: ${employee.displayName}, NPR ${facts.amountNpr}`,
      snapshot,
      facts,
      requesterUserId: employeeUserId ?? principal.userId,
      submittedByUserId: principal.userId,
      sodUserIds,
    });
    if (request.status === 'blocked') {
      throw new UnprocessableEntityException({
        code: 'NO_ELIGIBLE_APPROVER',
        message:
          'This claim cannot be submitted: a stage of its approval has nobody who may decide it. Ask an administrator to check the approvers.',
      });
    }
    return request.requestId;
  }

  async finalApprove(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    claim: ClaimRow,
  ): Promise<void> {
    // ExpenseClaimSubject locks the claim before this hook; keep totals and posting decisions on that row.
    if (this.advances === undefined && claim.advanceId !== null)
      throw new Error('AdvancesService is required to approve a claim linked to an advance');
    if (this.advances !== undefined)
      claim = await this.advances.applyClaimAtApproval(tx, scope, claim);
    const now = this.clock();
    const lines = await tx
      .select({
        amountNpr: expenseClaimLines.amountNpr,
        reimbursable: expenseClaimLines.reimbursable,
        projectId: expenseClaimLines.projectId,
        costCenterId: expenseClaimLines.costCenterId,
        description: expenseClaimLines.description,
        expenseAccountId: expenseCategories.expenseAccountId,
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
      .where(scoped(scope).where(expenseClaimLines, eq(expenseClaimLines.claimId, claim.id)))
      .orderBy(asc(expenseClaimLines.lineNo));
    const event = claimPostingEvent(claim, lines, {
      accountingDate: kathmanduDay(now),
      documentDate: kathmanduDay(claim.submittedAt ?? now),
    });
    if (event !== null) await this.ledger.recordPosting(tx, scope, actor, event);

    const status = parseDecimal(claim.payableNpr).gt(0) ? 'approved' : 'settled';
    if (status === 'approved') await this.handoffs.openForClaim(tx, scope, claim);
    await tx
      .update(expenseClaims)
      .set({
        status,
        approvedAt: now,
        version: sql`${expenseClaims.version} + 1`,
        updatedAt: now,
      })
      .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, claim.id)));
  }
}
