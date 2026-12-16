// Record builder for F09 journal detail and repost routes; each build creates a balanced two-line journal in tenant A.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const scopeOf = (ctx: Parameters<CrossTenantBuilder['build']>[0]) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/journals'],
    controlRoute: 'GET /v1/gl/journals/:id',
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const books = await client.query<{ current_generation: number }>(
          `INSERT INTO app.gl_books (tenant_id, organization_id, state, current_generation, opened_at, opened_by)
           VALUES ($1, $2, 'live', 1, now(), $3)
           ON CONFLICT (tenant_id, organization_id) DO UPDATE
             SET current_generation = greatest(app.gl_books.current_generation, 1), state = 'live',
                 opened_at = coalesce(app.gl_books.opened_at, now()), opened_by = coalesce(app.gl_books.opened_by, $3)
           RETURNING current_generation`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        const generation = books.rows[0]!.current_generation;
        const tag = randomUUID();
        const accountIds: string[] = [];
        for (const [code, name, type, normalSide] of [
          [`X${tag.slice(0, 8)}`, 'Cross-tenant journal debit', 'asset', 'debit'],
          [`Y${tag.slice(0, 8)}`, 'Cross-tenant journal credit', 'liability', 'credit'],
        ]) {
          const account = await client.query<{ id: string }>(
            `INSERT INTO app.gl_accounts (tenant_id, organization_id, code, name, type, normal_side, effective_from)
             VALUES ($1, $2, $3, $4, $5, $6, '2026-01-01') RETURNING id`,
            [scope.tenantId, scope.organizationId, code, name, type, normalSide],
          );
          accountIds.push(account.rows[0]!.id);
        }
        const sourceId = randomUUID();
        const event = await client.query<{ id: string }>(
          `INSERT INTO app.posting_events (tenant_id, organization_id, source_type, source_id, event, payload, created_by)
           VALUES ($1, $2, 'payment', $3, 'payment_verified', '{"documentNumber":"CT-F09"}'::jsonb, $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, sourceId, ctx.userA],
        );
        const journal = await client.query<{ id: string }>(
          `INSERT INTO app.journals (tenant_id, organization_id, generation, posting_event_id, revision,
             accounting_date, document_date, journal_type, source_type, source_id, source_number, total_npr)
           VALUES ($1, $2, $3, $4, 1, '2026-01-01', '2026-01-01', 'system', 'payment', $5, 'CT-F09', 1)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, generation, event.rows[0]!.id, sourceId],
        );
        for (const [index, accountId] of accountIds.entries()) {
          await client.query(
            `INSERT INTO app.journal_lines (tenant_id, organization_id, journal_id, line_no, gl_account_id,
               debit_npr, credit_npr, currency, amount, fx_rate, accounting_date, generation)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'NPR', 1, 1, '2026-01-01', $8)`,
            [
              scope.tenantId,
              scope.organizationId,
              journal.rows[0]!.id,
              index + 1,
              accountId,
              index === 0 ? 1 : 0,
              index === 0 ? 0 : 1,
              generation,
            ],
          );
        }
        return { id: journal.rows[0]!.id };
      });
    },
    bodies: {
      'POST /v1/gl/journals/:id/repost': { expectedVersion: 1, reason: 'Cross tenant probe' },
    },
  },
];
