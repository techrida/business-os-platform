import { companyBankAccounts, scoped } from '@bos/db';
import { eq } from 'drizzle-orm';

import { can, type Principal } from '../../platform/authz/can';
import type { DbTransaction, TxScope } from '../../platform/db/tx';

export function mayReadPayroll(principal: Principal): boolean {
  return can(principal, 'payroll.payout.read').allowed;
}

/** Ids of payroll accounts this caller may not see. */
export async function hiddenBankAccountIds(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal,
): Promise<string[]> {
  if (mayReadPayroll(principal)) return [];
  const rows = await tx
    .select({ id: companyBankAccounts.id })
    .from(companyBankAccounts)
    .where(
      scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.isPayrollAccount, true)),
    );
  return rows.map((row) => row.id);
}
