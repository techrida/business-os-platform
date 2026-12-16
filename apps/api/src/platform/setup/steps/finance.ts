import { GL_ACCOUNT_ROLES } from '@bos/contracts';
import { glAccountRoles, glAccounts, glBooks, manualJournals, scoped } from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';

import type { SetupStep } from '../setup-step';

export const FINANCE_SETUP_STEPS: readonly SetupStep[] = [
  {
    key: 'chart-of-accounts',
    label: 'Chart of accounts',
    href: '/accounting/accounts',
    order: 70,
    async isDone(tx, scope) {
      const active = await tx
        .select({ id: glAccounts.id })
        .from(glAccounts)
        .where(scoped(scope).where(glAccounts, eq(glAccounts.status, 'active')))
        .limit(1);
      if (active.length === 0) return false;

      const required = GL_ACCOUNT_ROLES.filter((r) => r.required).map((r) => r.key);
      const rows = await tx
        .selectDistinct({ roleKey: glAccountRoles.roleKey })
        .from(glAccountRoles)
        .where(
          scoped(scope).where(glAccountRoles, inArray(glAccountRoles.roleKey, required)),
        );
      return required.every((k) => rows.some((r) => r.roleKey === k));
    },
  },
  {
    key: 'opening-balances',
    label: 'Opening balances',
    href: '/accounting/opening',
    order: 80,
    async isDone(tx, scope) {
      const books = await tx
        .select({ state: glBooks.state })
        .from(glBooks)
        .where(scoped(scope).where(glBooks))
        .limit(1);
      if (books[0]?.state === 'live') return true;

      const rows = await tx
        .select({ id: manualJournals.id })
        .from(manualJournals)
        .where(
          scoped(scope).where(
            manualJournals,
            and(eq(manualJournals.kind, 'opening'), eq(manualJournals.status, 'posted')),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },
  },
];
