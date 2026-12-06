// The two example-config sources F06 registers (section 15 choice 9): the chart of accounts and the posting rule sets.
// tax_codes and withholding_codes are F20's.
import { glAccounts, postingRuleSets } from '@bos/db';
import { and, count, eq, inArray } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { ExampleConfigSource } from './example-config.registry';

export const glAccountsExampleSource: ExampleConfigSource = {
  table: 'gl_accounts',
  area: 'chart',
  async countExample(tx: DbTransaction, scope: TxScope): Promise<number> {
    const [row] = await tx
      .select({ n: count() })
      .from(glAccounts)
      .where(
        and(
          eq(glAccounts.tenantId, scope.tenantId),
          eq(glAccounts.organizationId, scope.organizationId),
          eq(glAccounts.isExample, true),
        ),
      );
    return row?.n ?? 0;
  },
  async markReviewed(tx, scope, ids, signoffId): Promise<number> {
    if (ids.length === 0) return 0;
    const rows = await tx
      .update(glAccounts)
      .set({ isExample: false, signoffId, updatedAt: new Date() })
      .where(
        and(
          eq(glAccounts.tenantId, scope.tenantId),
          eq(glAccounts.organizationId, scope.organizationId),
          inArray(glAccounts.id, [...ids]),
          eq(glAccounts.isExample, true),
        ),
      )
      .returning({ id: glAccounts.id });
    return rows.length;
  },
};

export const postingRuleSetsExampleSource: ExampleConfigSource = {
  table: 'posting_rule_sets',
  area: 'posting_rules',
  async countExample(tx: DbTransaction, scope: TxScope): Promise<number> {
    const [row] = await tx
      .select({ n: count() })
      .from(postingRuleSets)
      .where(
        and(
          eq(postingRuleSets.tenantId, scope.tenantId),
          eq(postingRuleSets.organizationId, scope.organizationId),
          eq(postingRuleSets.isExample, true),
        ),
      );
    return row?.n ?? 0;
  },
  async markReviewed(tx, scope, ids, signoffId): Promise<number> {
    if (ids.length === 0) return 0;
    const rows = await tx
      .update(postingRuleSets)
      .set({ isExample: false, signoffId, updatedAt: new Date() })
      .where(
        and(
          eq(postingRuleSets.tenantId, scope.tenantId),
          eq(postingRuleSets.organizationId, scope.organizationId),
          inArray(postingRuleSets.id, [...ids]),
          eq(postingRuleSets.isExample, true),
        ),
      )
      .returning({ id: postingRuleSets.id });
    return rows.length;
  },
};
