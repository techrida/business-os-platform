import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

const scopeOf = (ctx: CrossTenantContext) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

async function buildRun(ctx: CrossTenantContext): Promise<Readonly<Record<string, string>>> {
  const scope = scopeOf(ctx);
  return inBuilderTx(ctx, scope, async (client) => {
    const run = await client.query<{ id: string }>(
      `INSERT INTO app.posting_runs
         (tenant_id, organization_id, kind, generation, status, started_by, finished_at)
       SELECT $1, $2, 'rebuild', coalesce(max(generation), 0) + 1, 'failed', $3, now()
       FROM app.posting_runs WHERE tenant_id = $1 AND organization_id = $2
       RETURNING id`,
      [scope.tenantId, scope.organizationId, ctx.userA],
    );
    return { id: run.rows[0]!.id };
  });
}

async function buildException(ctx: CrossTenantContext): Promise<Readonly<Record<string, string>>> {
  const scope = scopeOf(ctx);
  return inBuilderTx(ctx, scope, async (client) => {
    const sourceId = randomUUID();
    const event = await client.query<{ id: string }>(
      `INSERT INTO app.posting_events
         (tenant_id, organization_id, source_type, source_id, event, payload, created_by)
       VALUES ($1, $2, 'payment', $3, 'payment_verified', $4::jsonb, $5)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        sourceId,
        JSON.stringify({ documentNumber: `XT-${sourceId.slice(0, 8)}` }),
        ctx.userA,
      ],
    );
    const books = await client.query<{ current_generation: number }>(
      `SELECT current_generation FROM app.gl_books WHERE tenant_id = $1 AND organization_id = $2`,
      [scope.tenantId, scope.organizationId],
    );
    const generation = books.rows[0]?.current_generation ?? 1;
    const exception = await client.query<{ id: string }>(
      `INSERT INTO app.posting_exceptions
         (tenant_id, organization_id, posting_event_id, generation, code, detail, attempts)
       VALUES ($1, $2, $3, $4, 'NO_RULE', '{"eventType":"payment_verified"}'::jsonb, 1)
       RETURNING id`,
      [scope.tenantId, scope.organizationId, event.rows[0]!.id, generation],
    );
    return { id: exception.rows[0]!.id };
  });
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/posting-runs'],
    controlRoute: 'GET /v1/gl/posting-runs/:id',
    build: buildRun,
  },
  {
    families: ['/v1/gl/exceptions'],
    controlRoute: 'POST /v1/gl/exceptions/:id/ignore',
    build: buildException,
    bodies: {
      'POST /v1/gl/exceptions/:id/retry': { expectedVersion: 1 },
      'POST /v1/gl/exceptions/:id/ignore': { expectedVersion: 1, reason: 'Cross tenant probe' },
    },
  },
];
