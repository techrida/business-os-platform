import {
  bankReconciliations,
  companyBankAccounts,
  glAccountLinks,
  glBooks,
  journalLines,
  scoped,
} from '@bos/db';
import { and, eq, lte, sql, inArray } from 'drizzle-orm';

import type { CloseCheck } from '../../gl/periods/close-check.registry';

export function bankReconciliationCloseCheck(): CloseCheck {
  return {
    key: 'bank_reconciliations',
    async run(tx, scope, period) {
      const accounts = await tx
        .selectDistinct({ bankAccountId: companyBankAccounts.id })
        .from(companyBankAccounts)
        .innerJoin(
          glAccountLinks,
          and(
            eq(glAccountLinks.tenantId, companyBankAccounts.tenantId),
            eq(glAccountLinks.organizationId, companyBankAccounts.organizationId),
            eq(glAccountLinks.ownerType, 'company_bank_account'),
            eq(glAccountLinks.ownerId, companyBankAccounts.id),
            eq(glAccountLinks.purpose, 'bank'),
          ),
        )
        .leftJoin(
          glBooks,
          and(
            eq(glBooks.tenantId, companyBankAccounts.tenantId),
            eq(glBooks.organizationId, companyBankAccounts.organizationId),
          ),
        )
        .innerJoin(
          journalLines,
          and(
            eq(journalLines.tenantId, glAccountLinks.tenantId),
            eq(journalLines.organizationId, glAccountLinks.organizationId),
            eq(journalLines.glAccountId, glAccountLinks.glAccountId),
            eq(journalLines.generation, sql<number>`coalesce(${glBooks.currentGeneration}, 0)`),
            lte(journalLines.accountingDate, period.endDate),
          ),
        )
        .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.status, 'active')));
      const bankAccountIds = accounts.map((account) => account.bankAccountId);
      if (bankAccountIds.length === 0) {
        return {
          ok: true,
          blockers: 0,
          detail: 'Every bank account is reconciled',
          link: '/accounting/bank/reconciliations',
        };
      }
      const approvedRows = await tx
        .select({
          bankAccountId: bankReconciliations.bankAccountId,
          asOfDate: sql<string>`max(${bankReconciliations.asOfDate})`,
        })
        .from(bankReconciliations)
        .where(
          scoped(scope).where(
            bankReconciliations,
            and(
              inArray(bankReconciliations.bankAccountId, bankAccountIds),
              eq(bankReconciliations.status, 'approved'),
            ),
          ),
        )
        .groupBy(bankReconciliations.bankAccountId);
      const latestByAccount = new Map(approvedRows.map((row) => [row.bankAccountId, row.asOfDate]));
      const blockers = bankAccountIds.filter(
        (bankAccountId) => (latestByAccount.get(bankAccountId) ?? '') < period.endDate,
      ).length;
      return {
        ok: blockers === 0,
        blockers,
        detail:
          blockers === 0
            ? 'Every bank account is reconciled'
            : `${blockers} bank accounts are not reconciled to ${period.endDate}`,
        link: '/accounting/bank/reconciliations',
      };
    },
  };
}
