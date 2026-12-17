// Link owner source for payroll components (P7 F28).
import { payrollComponents, scoped } from '@bos/db';
import { asc, sql } from 'drizzle-orm';

import type { GlLinkOwnerSource } from '../../ledger/gl-link-owner.registry';

export const payrollComponentLinkOwner: GlLinkOwnerSource = {
  ownerType: 'payroll_component',
  async listRows(tx, scope) {
    const rows = await tx
      .select({
        id: payrollComponents.id,
        code: payrollComponents.code,
        name: payrollComponents.name,
        status: payrollComponents.status,
      })
      .from(payrollComponents)
      .where(scoped(scope).where(payrollComponents))
      .orderBy(asc(payrollComponents.sort), asc(sql`lower(${payrollComponents.code})`));
    return rows.map((row) => ({
      ownerId: row.id,
      label: `${row.code} ${row.name}`,
      active: row.status === 'active',
    }));
  },
};
