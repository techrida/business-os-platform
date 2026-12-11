// 0915_report_view_approval_aging (unit C04), with src/schema/report-views.ts.
// Run with: pnpm --filter @bos/db exec vitest run src/report-view-approval-aging-schema.test.ts
//
// What must hold:
//   * the view has the Drizzle columns in the Drizzle order and reads with the caller's privileges
//     (security_invoker), so the base tables' row rules apply to whoever reads it;
//   * it holds one row per PENDING request at its current step, with the step's target, its waiting
//     time and the request's NPR amount when facts carry a valid one (and NULL otherwise).
import { randomUUID } from 'node:crypto';

import { getViewConfig, type PgView } from 'drizzle-orm/pg-core';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { rptApprovalAging } from './schema/report-views.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

const VIEWS: Record<string, PgView> = { rpt_approval_aging: rptApprovalAging };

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
      'bos.actor_id': 'system:report-view-approval-aging-test',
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

describe('approval aging view', () => {
  it('the view has the Drizzle columns and reads as the caller', async () => {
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

  it('one row per pending request at its current step', async () => {
    const tenant = await createTenantWithEntity(app);
    const scope: Scope = {
      tenantId: tenant.tenantId,
      organizationId: tenant.organizationId,
    };
    const approver = (
      await createStaffUser(app, {
        ...scope,
        idpOrgId: tenant.idpOrgId,
      })
    ).userId;
    await inTx(app, scope, async (c) => {
      await c.query(`UPDATE app.users SET display_name = 'Asha Rai' WHERE id = $1`, [approver]);
    });

    const seeded = await inTx(app, scope, async (c) => {
      const definitionId = (
        await c.query<{ id: string }>(
          `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
           VALUES ($1, $2, $3, 'Memo', 'test_memo') RETURNING id`,
          [scope.tenantId, scope.organizationId, `wf-${randomUUID()}`],
        )
      ).rows[0]!.id;
      const versionId = (
        await c.query<{ id: string }>(
          `INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, spec)
           VALUES ($1, $2, $3, 1, '{}') RETURNING id`,
          [scope.tenantId, scope.organizationId, definitionId],
        )
      ).rows[0]!.id;
      const request = async (
        facts: string,
        status: 'pending' | 'approved',
        currentSeq: number,
      ): Promise<string> =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.approval_requests (tenant_id, organization_id, definition_id, workflow_version_id,
               document_type, document_id, document_number, title, snapshot, snapshot_sha256, facts,
               requester_user_id, sod_user_ids, status, current_seq, decided_at)
             VALUES ($1, $2, $3, $4, 'test_memo', $5, $6, 'A memo', '{}', $7, $8::jsonb, $9, $10, $11, $12,
               CASE WHEN $11 = 'approved' THEN now() END)
             RETURNING id`,
            [
              scope.tenantId,
              scope.organizationId,
              definitionId,
              versionId,
              randomUUID(),
              `MEMO-${randomUUID().slice(0, 8)}`,
              Buffer.alloc(32, 1),
              facts,
              approver,
              [approver],
              status,
              currentSeq,
            ],
          )
        ).rows[0]!.id;
      const step = async (
        requestId: string,
        seq: number,
        status: 'active' | 'approved',
      ): Promise<void> => {
        await c.query(
          `INSERT INTO app.approval_steps
             (tenant_id, organization_id, request_id, seq, kind, user_id, reason, status, activated_at)
           VALUES ($1, $2, $3, $4, 'user', $5, 'test', $6, now() - interval '30 hours')`,
          [scope.tenantId, scope.organizationId, requestId, seq, approver, status],
        );
      };

      // Pending at step 2: step 1 approved, step 2 active, with a valid NPR amount.
      const atStepTwo = await request('{"amountNpr":"1200.50"}', 'pending', 2);
      await step(atStepTwo, 1, 'approved');
      await step(atStepTwo, 2, 'active');
      // Approved: not part of the section.
      const approved = await request('{"amountNpr":"500.00"}', 'approved', 1);
      await step(approved, 1, 'approved');
      // Pending with a non-numeric amount: the amount stays NULL.
      const badAmount = await request('{"amountNpr":"abc"}', 'pending', 1);
      await step(badAmount, 1, 'active');
      return { atStepTwo, approved, badAmount };
    });

    const { rows } = await inTx(app, scope, async (c) =>
      c.query<{
        request_id: string;
        current_seq: number;
        target_kind: string;
        target: string;
        amount_npr: string | null;
      }>(
        `SELECT request_id, current_seq, target_kind, target, amount_npr
           FROM app.rpt_approval_aging WHERE tenant_id = $1 ORDER BY request_id`,
        [scope.tenantId],
      ),
    );
    expect(rows.map((r) => r.request_id).sort()).toEqual(
      [seeded.atStepTwo, seeded.badAmount].sort(),
    );

    const first = rows.find((r) => r.request_id === seeded.atStepTwo)!;
    expect(first.current_seq).toBe(2);
    expect(first.target_kind).toBe('user');
    expect(first.target).toBe('Asha Rai');
    expect(first.amount_npr).toBe('1200.50');

    const other = rows.find((r) => r.request_id === seeded.badAmount)!;
    expect(other.amount_npr).toBeNull();
  });
});
