import { randomUUID } from 'node:crypto';

import type { PostingComponent, PostingEventV2 } from '@bos/contracts';
import { glAccountRoles, glAccounts, postingRuleSets, postingRules } from '@bos/db';
import { eq, sql } from 'drizzle-orm';

import type { Db } from '../../../../platform/db/db.module';
import { type Actor, type TxScope, withTx } from '../../../../platform/db/tx';
import type { LedgerService } from '../../../ledger/ledger.service';

export const POSTER_TEST_EVENT = 'finance.vendor_credit_note.posted';
export const POSTER_C1 = 'expense';
export const POSTER_C2 = 'grni_clearing';
export const POSTER_C3 = 'vat_input';
export const POSTER_DATE = '2026-08-17';

export type RuleSeedInput = Omit<
  typeof postingRules.$inferInsert,
  'tenantId' | 'organizationId' | 'ruleSetId' | 'eventType' | 'accountSource'
> & { eventType?: string; accountSource?: 'role' | 'link' | 'fixed' };

export const roleRule = (
  componentKey: string,
  lineNo: number,
  side: 'debit' | 'credit',
  roleKey: string,
): RuleSeedInput => ({
  componentKey,
  lineNo,
  side,
  roleKey,
});

export const STANDARD_POSTER_RULES: RuleSeedInput[] = [
  { ...roleRule(POSTER_C1, 1, 'debit', 'ar_control'), carryDimensions: ['party'] },
  roleRule(POSTER_C2, 1, 'credit', 'revenue_services'),
  roleRule(POSTER_C3, 1, 'credit', 'vat_output'),
];

export function createPosterFixtureHelpers(getDb: () => Db, seed: Actor, ledger: LedgerService) {
  const seedTx = <T>(w: { scope: TxScope }, fn: Parameters<typeof withTx<T>>[3]): Promise<T> =>
    withTx(getDb(), w.scope, seed, fn);

  async function seedBooks(
    w: { scope: TxScope },
    state: 'setup' | 'trial' | 'live' = 'trial',
    generation = 1,
    booksStartDate: string | null = null,
    openedBy: string | null = null,
  ): Promise<void> {
    await seedTx(w, (tx) =>
      tx.execute(sql`
        INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation, books_start_date, opened_at,
          opened_by)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${state}, ${generation}, ${booksStartDate},
          ${state === 'live' ? sql`now()` : null}, ${state === 'live' ? openedBy : null})`),
    );
  }

  async function insertAccount(
    w: { scope: TxScope },
    code: string,
    over: Partial<typeof glAccounts.$inferInsert> = {},
  ): Promise<string> {
    const [row] = await seedTx(w, (tx) =>
      tx
        .insert(glAccounts)
        .values({
          ...w.scope,
          code,
          name: `Account ${code}`,
          type: 'asset',
          normalSide: 'debit',
          effectiveFrom: '2000-01-01',
          ...over,
        })
        .returning({ id: glAccounts.id }),
    );
    return row!.id;
  }

  async function setRole(
    w: { scope: TxScope },
    roleKey: string,
    glAccountId: string,
  ): Promise<void> {
    await seedTx(w, (tx) =>
      tx
        .insert(glAccountRoles)
        .values({ ...w.scope, roleKey, glAccountId, effectiveFrom: '2000-01-01' }),
    );
  }

  async function seedAccounts(w: {
    scope: TxScope;
  }): Promise<{ ar: string; revenue: string; vat: string; rounding: string }> {
    const accounts = {
      ar: await insertAccount(w, '1100', { isControl: true }),
      revenue: await insertAccount(w, '4000', { type: 'income', normalSide: 'credit' }),
      vat: await insertAccount(w, '2200', { type: 'liability', normalSide: 'credit' }),
      rounding: await insertAccount(w, '9999', { type: 'expense' }),
    };
    await setRole(w, 'ar_control', accounts.ar);
    await setRole(w, 'revenue_services', accounts.revenue);
    await setRole(w, 'vat_output', accounts.vat);
    await setRole(w, 'rounding', accounts.rounding);
    return accounts;
  }

  async function seedRuleSet(
    w: { scope: TxScope; user: Actor },
    rules: RuleSeedInput[],
    over: {
      status?: 'draft' | 'active' | 'retired';
      effectiveFrom?: string;
      isExample?: boolean;
    } = {},
  ): Promise<string> {
    const status = over.status ?? 'active';
    return seedTx(w, async (tx) => {
      const { rows } = await tx.execute<{ version: number }>(sql`
        SELECT coalesce(max(version), 0) + 1 AS version FROM app.posting_rule_sets
        WHERE tenant_id = ${w.scope.tenantId} AND organization_id = ${w.scope.organizationId}`);
      const [set] = await tx
        .insert(postingRuleSets)
        .values({
          ...w.scope,
          version: rows[0]!.version,
          isExample: over.isExample ?? false,
          createdBy: w.user.id,
        })
        .returning({ id: postingRuleSets.id });
      if (rules.length > 0) {
        await tx.insert(postingRules).values(
          rules.map((r) => ({
            ...w.scope,
            ruleSetId: set!.id,
            eventType: POSTER_TEST_EVENT,
            accountSource: 'role' as const,
            ...r,
          })),
        );
      }
      if (status !== 'draft') {
        await tx
          .update(postingRuleSets)
          .set({
            status,
            effectiveFrom: over.effectiveFrom ?? '2000-01-01',
            activatedAt: new Date(),
          })
          .where(eq(postingRuleSets.id, set!.id));
      }
      return set!.id;
    });
  }

  function testEvent(
    w: { customer: string; openItem: string },
    over: Partial<PostingEventV2> = {},
    amounts = ['113.00', '100.00', '13.00'],
  ): PostingEventV2 {
    const [a1, a2, a3] = amounts;
    const components: PostingComponent[] = [
      { key: POSTER_C1, amount: a1!, amountNpr: a1!, dims: { openItemId: w.openItem } },
      { key: POSTER_C2, amount: a2!, amountNpr: a2! },
      { key: POSTER_C3, amount: a3!, amountNpr: a3! },
    ];
    return {
      eventType: POSTER_TEST_EVENT,
      sourceType: 'vendor_credit_note',
      sourceId: randomUUID(),
      accountingDate: POSTER_DATE,
      documentDate: POSTER_DATE,
      documentNumber: `VCN-${randomUUID().slice(0, 6)}`,
      currency: 'NPR',
      fxRate: '1',
      party: { kind: 'customer', id: w.customer },
      components,
      ...over,
    };
  }

  async function recordV2(
    w: { scope: TxScope; user: Actor },
    event: PostingEventV2,
  ): Promise<string> {
    const { event: row } = await withTx(getDb(), w.scope, w.user, (tx) =>
      ledger.recordPosting(tx, w.scope, w.user, event),
    );
    return row.id;
  }

  return {
    seedTx,
    seedBooks,
    insertAccount,
    setRole,
    seedAccounts,
    seedRuleSet,
    testEvent,
    recordV2,
  };
}
