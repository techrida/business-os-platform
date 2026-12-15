import { cashAccounts, scoped } from '@bos/db';
import { asc } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../platform/db/tx';
import type { GlLinkOwnerRow, GlLinkOwnerSource } from '../ledger/gl-link-owner.registry';

export const cashAccountLinkOwner: GlLinkOwnerSource = {
  ownerType: 'cash_account',
  async listRows(tx: DbTransaction, scope: TxScope): Promise<GlLinkOwnerRow[]> {
    const rows = await tx
      .select({ id: cashAccounts.id, name: cashAccounts.name, status: cashAccounts.status })
      .from(cashAccounts)
      .where(scoped(scope).where(cashAccounts))
      .orderBy(asc(cashAccounts.name), asc(cashAccounts.id));
    return rows.map((row) => ({
      ownerId: row.id,
      label: row.name,
      active: row.status === 'active',
    }));
  },
};
