// Real migrator, PostgreSQL and caller privileges; no fakes.
// Run: pnpm --filter @bos/db exec vitest run src/report-view-approval-aging-schema.test.ts
import { randomUUID } from 'node:crypto';
import { getViewConfig } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { rptApprovalAging } from './schema/report-views.js';
import { createStaffUser, createTenantWithEntity } from './testing/fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;
beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  app = new Pool({ connectionString: testDb.appUrl, max: 1 });
});
afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});
it('the view has the Drizzle columns and reads as the caller', async () => {
  const columns = await owner.query<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema='app' AND table_name='rpt_approval_aging' ORDER BY ordinal_position",
  );
  expect(columns.rows.map((c) => c.column_name)).toEqual(
    Object.values(getViewConfig(rptApprovalAging).selectedFields).map(
      (f) => (f as { name: string }).name,
    ),
  );
  const options = await owner.query<{ reloptions: string[] }>(
    "SELECT reloptions FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='app' AND c.relname='rpt_approval_aging'",
  );
  expect(options.rows[0]!.reloptions).toContain('security_invoker=true');
});
it('one row per pending request at its current step', async () => {
  const scope = await createTenantWithEntity(app);
  const user = await createStaffUser(app, { ...scope, idpOrgId: scope.idpOrgId });
  const c = await owner.connect();
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  try {
    await c.query('BEGIN');
    for (const [k, v] of Object.entries({
      'bos.tenant_id': scope.tenantId,
      'bos.organization_id': scope.organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:c04-test',
      'bos.correlation_id': randomUUID(),
    }))
      await c.query('SELECT set_config($1,$2,true)', [k, v]);
    await c.query("UPDATE app.users SET display_name='Approver' WHERE id=$1", [user.userId]);
    const d = await c.query<{ id: string }>(
      "INSERT INTO app.workflow_definitions(tenant_id,organization_id,key,name,document_type) VALUES($1,$2,'c04','C04','test_memo') RETURNING id",
      [scope.tenantId, scope.organizationId],
    );
    const version = await c.query<{ id: string }>(
      "INSERT INTO app.workflow_versions(tenant_id,organization_id,definition_id,version,spec) VALUES($1,$2,$3,1,'{}') RETURNING id",
      [scope.tenantId, scope.organizationId, d.rows[0]!.id],
    );
    for (let i = 0; i < 3; i++) {
      await c.query(
        `INSERT INTO app.approval_requests(id,tenant_id,organization_id,definition_id,workflow_version_id,document_type,document_id,document_number,title,snapshot,snapshot_sha256,facts,requester_user_id,sod_user_ids,status,current_seq,decided_at)
        VALUES($1,$2,$3,$4,$5,'test_memo',$6,$7,'Test','{}',decode(repeat('00',32),'hex'),$8,$9,'{}',$10,$11,CASE WHEN $10='approved' THEN now() END)`,
        [
          ids[i],
          scope.tenantId,
          scope.organizationId,
          d.rows[0]!.id,
          version.rows[0]!.id,
          randomUUID(),
          `C04-${i}`,
          JSON.stringify({ amountNpr: i === 2 ? 'abc' : '1200.50' }),
          user.userId,
          i === 1 ? 'approved' : 'pending',
          i === 0 ? 2 : 1,
        ],
      );
      for (let seq = 1; seq <= (i === 0 ? 2 : 1); seq++)
        await c.query(
          `INSERT INTO app.approval_steps(tenant_id,organization_id,request_id,seq,kind,user_id,reason,status,activated_at)
        VALUES($1,$2,$3,$4,'user',$5,'Check',$6,now()-interval '2 hours')`,
          [
            scope.tenantId,
            scope.organizationId,
            ids[i],
            seq,
            user.userId,
            i === 0 && seq === 1 ? 'approved' : 'active',
          ],
        );
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  const reader = await app.connect();
  try {
    await reader.query('BEGIN');
    await reader.query("SELECT set_config('bos.tenant_id',$1,true)", [scope.tenantId]);
    const result = await reader.query(
      'SELECT * FROM app.rpt_approval_aging WHERE organization_id=$1 ORDER BY document_number',
      [scope.organizationId],
    );
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      request_id: ids[0],
      current_seq: 2,
      target: 'Approver',
      amount_npr: '1200.50',
    });
    expect(result.rows[1]).toMatchObject({ request_id: ids[2], amount_npr: null });
    await reader.query('COMMIT');
  } finally {
    reader.release();
  }
});
