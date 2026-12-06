// 0855_report_views_pipeline_quotations (unit C03), with src/schema/report-views.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/report-views-schema.test.ts
//
// What must hold:
//   * each view has the Drizzle columns in the Drizzle order and reads with the caller's privileges
//     (security_invoker), so the base tables' row rules apply to whoever reads it;
//   * days_in_stage counts from the latest move into the current stage, else from the deal's creation.
import { randomUUID } from 'node:crypto';

import { getViewConfig, type PgView } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { rptPipeline, rptQuotations } from './schema/report-views.js';
import { createParty, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const VIEWS: Record<string, PgView> = { rpt_pipeline: rptPipeline, rpt_quotations: rptQuotations };

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

async function inTx<T>(pool: Pool, scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const settings: Record<string, string> = {
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:report-views-test',
      'bos.correlation_id': randomUUID(),
    };
    for (const [key, value] of Object.entries(settings)) {
      await c.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

async function seedCustomer(scope: Scope): Promise<string> {
  const { partyId } = await createParty(app, { tenantId: scope.tenantId, kind: 'customer' });
  await inTx(app, scope, async (c) => {
    await c.query(
      `INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
       VALUES ($1, $2, $3, 'Acme Pvt. Ltd.', 'acme', 'Durbar Marg 1', 'Kathmandu')`,
      [partyId, scope.tenantId, `CUS-${partyId.slice(0, 8)}`],
    );
  });
  return partyId;
}

/** An opportunity in `negotiation` created `createdDaysAgo` days ago; returns its id. */
async function seedNegotiation(
  scope: Scope,
  customerId: string,
  createdDaysAgo: number,
): Promise<string> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id, stage, created_at)
       VALUES ($1, $2, $3, 'Deal', $4, 'negotiation', now() - make_interval(days => $5::int)) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        `OPP-${randomUUID().slice(0, 8)}`,
        customerId,
        createdDaysAgo,
      ],
    );
    return rows[0]!.id;
  });
}

async function daysInStage(scope: Scope, opportunityId: string): Promise<number> {
  return inTx(app, scope, async (c) => {
    const { rows } = await c.query<{ days_in_stage: number }>(
      'SELECT days_in_stage FROM app.rpt_pipeline WHERE opportunity_id = $1',
      [opportunityId],
    );
    return rows[0]!.days_in_stage;
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('reporting views', () => {
  it('the views have the Drizzle columns and read as the caller', async () => {
    for (const [name, view] of Object.entries(VIEWS)) {
      const drizzleColumns = Object.values(getViewConfig(view).selectedFields).map(
        (field) => (field as { name: string }).name,
      );
      const { rows: columns } = await owner.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'app' AND table_name = $1 ORDER BY ordinal_position`,
        [name],
      );
      expect(columns.map((r) => r.column_name)).toEqual(drizzleColumns);
      const { rows: options } = await owner.query<{ reloptions: string[] | null }>(
        `SELECT c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'app' AND c.relname = $1`,
        [name],
      );
      expect(options[0]?.reloptions).toContain('security_invoker=true');
    }
  });

  it('days in stage counts from the latest move into the current stage', async () => {
    const scope = await createTenantWithEntity(app);
    const customerId = await seedCustomer(scope);

    const moved = await seedNegotiation(scope, customerId, 10);
    await inTx(app, scope, async (c) => {
      await c.query(
        `INSERT INTO app.opportunity_stage_history
           (tenant_id, organization_id, opportunity_id, from_stage, to_stage, actor_kind, created_at)
         VALUES ($1, $2, $3, 'qualified', 'negotiation', 'system', now() - interval '3 days')`,
        [scope.tenantId, scope.organizationId, moved],
      );
    });
    expect(await daysInStage(scope, moved)).toBe(3);

    const untouched = await seedNegotiation(scope, customerId, 10);
    expect(await daysInStage(scope, untouched)).toBe(10);
  });
});
