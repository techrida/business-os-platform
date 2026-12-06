// Integration test for loadApprovalDocumentTypes (P7, H01; RESOLUTIONS-R3 R-13, R-07): the approval steps, actions and
// request events of an audit page are classified by their request's document type, read in one query inside the
// caller's transaction and only within the caller's tenant. Needs Docker (a database of its own).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-audit-approvals.test.ts
import { randomUUID } from 'node:crypto';

import type { AuditEventDto } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Db, DbTransaction } from '../db/db.module';
import { READ_ONLY, systemActor, type TxScope, withTx } from '../db/tx';
import { loadApprovalDocumentTypes } from './people-audit-approvals';

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let LA: string;
let QA: string;
let LB: string;

/** One published workflow per document type, then one approved request of that type; returns the request id. */
async function insertRequest(
  tx: DbTransaction,
  scope: TxScope,
  documentType: string,
  requesterUserId: string,
): Promise<string> {
  const d = await tx.execute<{ id: string }>(sql`INSERT INTO app.workflow_definitions
      (tenant_id, organization_id, key, name, document_type)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentType}, ${documentType}, ${documentType}) RETURNING id`);
  const definitionId = d.rows[0]!.id;
  const v = await tx.execute<{ id: string }>(sql`INSERT INTO app.workflow_versions
      (tenant_id, organization_id, definition_id, version, status, spec, published_at)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${definitionId}, 1, 'published',
            ${JSON.stringify({ documentType, steps: [], rules: [] })}::jsonb, now()) RETURNING id`);
  const versionId = v.rows[0]!.id;
  await tx.execute(
    sql`UPDATE app.workflow_definitions SET current_version_id = ${versionId} WHERE id = ${definitionId}`,
  );
  const request = await tx.execute<{ id: string }>(sql`INSERT INTO app.approval_requests
      (tenant_id, organization_id, definition_id, workflow_version_id, document_type, document_id, document_number,
       title, snapshot, snapshot_sha256, facts, requester_user_id, sod_user_ids, status, current_seq, decided_at)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${definitionId}, ${versionId}, ${documentType},
            ${randomUUID()}, 'H01-1', 'H01', '{}'::jsonb, decode(repeat('00', 32), 'hex'), '{}'::jsonb,
            ${requesterUserId}, ARRAY[]::uuid[], 'approved', 1, now())
    RETURNING id`);
  return request.rows[0]!.id;
}

let seq = 0;
function event(entityType: string, after: unknown, entityId: string = randomUUID()): AuditEventDto {
  seq += 1;
  return {
    id: String(seq),
    tenantId: scopeA.tenantId,
    organizationId: scopeA.organizationId,
    chainMonth: '2026-12-01',
    seq,
    occurredAt: '2026-12-06T10:00:00.000000Z',
    actorKind: 'system',
    actorId: 'system:h01-test',
    action: `${entityType}.insert`,
    entityType,
    entityId,
    before: null,
    after,
    meta: null,
    canonical: { before: null, after: JSON.stringify(after), meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-h01',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  };
}

const scopeOf = (t: TenantWithEntity): TxScope => ({
  tenantId: t.tenantId,
  organizationId: t.organizationId,
});

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 5 });
  db = drizzle({ client: appPool });

  // Every pool fixture runs before any withTx below: a fixture's own transaction would wait on the tenant audit lock
  // an outer write transaction holds.
  const tenantA = await createTenantWithEntity(appPool);
  const tenantB = await createTenantWithEntity(appPool);
  const { userId: userA } = await createStaffUser(appPool, { ...tenantA, roleKeys: [] });
  const { userId: userB } = await createStaffUser(appPool, { ...tenantB, roleKeys: [] });
  scopeA = scopeOf(tenantA);
  const scopeB = scopeOf(tenantB);

  await withTx(db, scopeA, systemActor('h01-test'), async (tx) => {
    LA = await insertRequest(tx, scopeA, 'leave_request', userA);
    QA = await insertRequest(tx, scopeA, 'quotation', userA);
  });
  await withTx(db, scopeB, systemActor('h01-test'), async (tx) => {
    LB = await insertRequest(tx, scopeB, 'leave_request', userB);
  });
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('loadApprovalDocumentTypes', () => {
  it('maps each request id of a step, action or request event to its document type', async () => {
    const events = [
      event('approval_steps', { request_id: LA }),
      event('approval_actions', { request_id: QA }),
    ];
    const types = await withTx(
      db,
      scopeA,
      systemActor('h01-test'),
      (tx) => loadApprovalDocumentTypes(tx, scopeA, events),
      READ_ONLY,
    );
    expect(types).toEqual(
      new Map([
        [LA, 'leave_request'],
        [QA, 'quotation'],
      ]),
    );
  });

  it("returns nothing for another tenant's request", async () => {
    const events = [
      event('approval_steps', { request_id: LA }),
      event('approval_actions', { request_id: QA }),
      event('approval_request', { status: 'approved' }, LB),
    ];
    const types = await withTx(
      db,
      scopeA,
      systemActor('h01-test'),
      (tx) => loadApprovalDocumentTypes(tx, scopeA, events),
      READ_ONLY,
    );
    expect(types).toEqual(
      new Map([
        [LA, 'leave_request'],
        [QA, 'quotation'],
      ]),
    );
    expect(types.has(LB)).toBe(false);
  });

  it('skips a request id that is not a uuid', async () => {
    const events = [
      event('approval_steps', { request_id: LA }),
      event('approval_actions', { request_id: QA }),
      event('approval_request', { status: 'approved' }, LB),
      event('approval_actions', { request_id: 'p-1' }),
    ];
    const types = await withTx(
      db,
      scopeA,
      systemActor('h01-test'),
      (tx) => loadApprovalDocumentTypes(tx, scopeA, events),
      READ_ONLY,
    );
    expect(types).toEqual(
      new Map([
        [LA, 'leave_request'],
        [QA, 'quotation'],
      ]),
    );
  });

  it('runs no query for a page without approval-linked rows', async () => {
    const tx = {
      select: () => {
        throw new Error('queried');
      },
    } as unknown as DbTransaction;
    const types = await loadApprovalDocumentTypes(tx, scopeA, [event('memo', { request_id: QA })]);
    expect(types.size).toBe(0);
  });
});
