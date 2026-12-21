// 0228: the decision inputs of a submitted UAT waiver are immutable, but the decision itself may still be recorded.
import { randomUUID } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createParty, createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

interface Scope {
  tenantId: string;
  organizationId: string;
}

let testDb: TestDatabase;
let app: Pool;

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = new Pool({ connectionString: testDb.appUrl, max: 2 });
});

afterAll(async () => {
  await app?.end();
  await testDb?.drop();
});

async function inTx<T>(scope: Scope, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `SELECT set_config('bos.actor_kind', 'system', true),
              set_config('bos.actor_id', 'system:uat-waiver-freeze-test', true),
              set_config('bos.correlation_id', $1, true),
              set_config('bos.tenant_id', $2, true),
              set_config('bos.organization_id', $3, true)`,
      [randomUUID(), scope.tenantId, scope.organizationId],
    );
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

async function setup() {
  const scope = await createTenantWithEntity(app);
  const { userId } = await createStaffUser(app, scope);
  const { userId: otherUserId } = await createStaffUser(app, scope);
  const { partyId } = await createParty(app, { tenantId: scope.tenantId, kind: 'customer' });
  const entity = [scope.tenantId, scope.organizationId];

  return inTx(scope, async (c) => {
    const insert = async (sql: string, params: unknown[]) =>
      (await c.query<{ id: string }>(sql, params)).rows[0]!.id;
    await c.query(
      `UPDATE app.parties
          SET legal_name = 'Acme Pvt. Ltd.', address_line = 'Durbar Marg 1', address_city = 'Kathmandu'
        WHERE tenant_id = $1 AND id = $2`,
      [scope.tenantId, partyId],
    );
    await c.query(`INSERT INTO app.customers (id, tenant_id) VALUES ($1, $2)`, [
      partyId,
      scope.tenantId,
    ]);
    const project = () =>
      insert(
        `INSERT INTO app.projects
           (tenant_id, organization_id, code, name, origin, type, customer_party_id,
            project_manager_user_id, manual_reason)
         VALUES ($1, $2, $3, 'Website rebuild', 'manual', 'software', $4, $5, 'No handover yet')
         RETURNING id`,
        [...entity, `PRJ-${randomUUID().slice(0, 8)}`, partyId, userId],
      );
    const projectId = await project();
    const otherProjectId = await project();
    const session = (project: string) =>
      insert(
        `INSERT INTO app.uat_sessions (tenant_id, organization_id, project_id, title)
         VALUES ($1, $2, $3, 'Acceptance testing') RETURNING id`,
        [...entity, project],
      );
    const sessionId = await session(projectId);
    const otherSessionId = await session(projectId);
    const observationId = await insert(
      `INSERT INTO app.uat_observations (tenant_id, organization_id, uat_session_id, severity, description)
       VALUES ($1, $2, $3, 'critical', 'Invoice totals do not match') RETURNING id`,
      [...entity, sessionId],
    );
    const waiverId = await insert(
      `INSERT INTO app.uat_waivers
         (tenant_id, organization_id, project_id, uat_session_id, reason, amount_npr,
          critical_count, requested_by)
       VALUES ($1, $2, $3, $4, 'Go live with a workaround', 50000, 1, $5) RETURNING id`,
      [...entity, projectId, sessionId, userId],
    );
    await c.query(
      `INSERT INTO app.uat_waiver_observations
         (tenant_id, organization_id, uat_session_id, waiver_id, observation_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [...entity, sessionId, waiverId, observationId],
    );
    const definitionId = await insert(
      `INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
       VALUES ($1, $2, 'uat_waiver', 'Acceptance testing waiver', 'uat_waiver') RETURNING id`,
      entity,
    );
    const spec = JSON.stringify({ documentType: 'uat_waiver', steps: [], rules: [] });
    const versionId = await insert(
      `INSERT INTO app.workflow_versions
         (tenant_id, organization_id, definition_id, version, status, spec, published_at)
       VALUES ($1, $2, $3, 1, 'published', $4::jsonb, now()) RETURNING id`,
      [...entity, definitionId, spec],
    );
    await c.query('UPDATE app.workflow_definitions SET current_version_id = $1 WHERE id = $2', [
      versionId,
      definitionId,
    ]);
    const requestId = await insert(
      `INSERT INTO app.approval_requests
         (tenant_id, organization_id, definition_id, workflow_version_id, document_type, document_id,
          document_number, title, snapshot, snapshot_sha256, facts, requester_user_id, sod_user_ids,
          status, current_seq)
       VALUES ($1, $2, $3, $4, 'uat_waiver', $5, 'UAT-1', 'Decision', '{}'::jsonb,
               decode(repeat('00', 32), 'hex'), '{}'::jsonb, $6, ARRAY[]::uuid[], 'pending', 1)
       RETURNING id`,
      [...entity, definitionId, versionId, waiverId, userId],
    );
    return { scope, waiverId, requestId, otherProjectId, otherSessionId, otherUserId };
  });
}

async function submit({ scope, waiverId, requestId }: Awaited<ReturnType<typeof setup>>) {
  await inTx(scope, (c) =>
    c.query('UPDATE app.uat_waivers SET approval_request_id = $2 WHERE id = $1', [
      waiverId,
      requestId,
    ]),
  );
}

const IMMUTABLE = { code: '23514', constraint: 'uat_waivers_immutable_check' };

describe('submitted UAT waiver decision inputs (0228)', () => {
  it('allows changing the amount on a draft pending waiver before submission', async () => {
    const { scope, waiverId } = await setup();
    const { rows } = await inTx(scope, (c) =>
      c.query<{ amount_npr: string; approval_request_id: string | null }>(
        `UPDATE app.uat_waivers SET amount_npr = 60000 WHERE id = $1
         RETURNING amount_npr, approval_request_id`,
        [waiverId],
      ),
    );
    expect(rows).toEqual([{ amount_npr: '60000.00', approval_request_id: null }]);
  });

  it('refuses changes to every decision input once a pending waiver is submitted', async () => {
    const fixture = await setup();
    const { scope, waiverId, otherProjectId, otherSessionId, otherUserId } = fixture;
    await submit(fixture);
    const changes = [
      ['amount_npr', 60000],
      ['reason', 'Different decision reason'],
      ['critical_count', 2],
      ['approval_request_id', null],
      ['requested_by', otherUserId],
      ['project_id', otherProjectId],
      ['uat_session_id', otherSessionId],
    ] as const;
    // Each write gets its own transaction so the first rejection cannot mask the other checks.
    for (const [column, value] of changes) {
      await expect(
        inTx(scope, (c) =>
          c.query(`UPDATE app.uat_waivers SET ${column} = $2 WHERE id = $1`, [waiverId, value]),
        ),
        column,
      ).rejects.toMatchObject(IMMUTABLE);
    }
  });

  it.each(['approved', 'rejected', 'withdrawn'] as const)(
    'allows a submitted pending waiver to become %s without changing its decision inputs',
    async (status) => {
      const fixture = await setup();
      const { scope, waiverId, requestId } = fixture;
      await submit(fixture);
      const { rows } = await inTx(scope, async (c) => {
        await c.query(
          `UPDATE app.approval_requests SET status = $2, decided_at = now() WHERE id = $1`,
          [requestId, status === 'withdrawn' ? 'cancelled' : status],
        );
        return c.query<{ status: string; decided_at: Date | null }>(
          `UPDATE app.uat_waivers
           SET status = $2, decided_at = CASE WHEN $2 = 'withdrawn' THEN NULL ELSE now() END
           WHERE id = $1 RETURNING status, decided_at`,
          [waiverId, status],
        );
      });
      expect(rows[0]?.status).toBe(status);
      expect(rows[0]?.decided_at === null).toBe(status === 'withdrawn');
    },
  );
});
