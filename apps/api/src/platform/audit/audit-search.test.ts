// Integration tests for the audit search, paging, detail, action list and export of AuditService (unit X-S01): a
// real database (needs Docker). Every test seeds its own tenant, so counts are exact. Reads run with no request and
// no tenant on the pool: the service opens its own read-only transaction (R-07).
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/audit-search.test.ts
import { randomUUID } from 'node:crypto';

import { type AuditEventDto, PERMISSIONS, type Permission, type Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, type TenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import type { Db, DbTransaction } from '../db/db.module';
import { type Actor, READ_ONLY, systemActor, type TxScope, withTx } from '../db/tx';
import {
  AUDIT_ID_MAX,
  type AuditRecordInput,
  AuditService,
  decodeAuditCursor,
  encodeAuditCursor,
} from './audit.service';

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let service: AuditService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 5 });
  db = drizzle({ client: appPool });
  service = new AuditService(db);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

const write = (s: TxScope, actor: Actor, e: AuditRecordInput) =>
  withTx(db, s, actor, (tx) => service.record(tx, e));
const userActor = (id: string) => ({ kind: 'user' as const, id, correlationId: `corr-${id}` });
const scopeOf = (t: TenantWithEntity): TxScope => ({
  tenantId: t.tenantId,
  organizationId: t.organizationId,
});

/** A tenant with its default entity and `n` staff users. */
async function seed(
  n: number,
): Promise<{ tenant: TenantWithEntity; scope: TxScope; users: string[] }> {
  const tenant = await createTenantWithEntity(appPool);
  const users: string[] = [];
  for (let i = 0; i < n; i += 1) {
    users.push((await createStaffUser(appPool, { ...tenant, roleKeys: [] })).userId);
  }
  return { tenant, scope: scopeOf(tenant), users };
}

function staff(granted: Permission[], over: Partial<Principal> = {}): Principal {
  return {
    userId: randomUUID(),
    zitadelUserId: 'z-me',
    tenantId: randomUUID(),
    organizationId: randomUUID(),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: randomUUID(),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, 'all'])),
    ...over,
  };
}
const founder = (userId: string) =>
  staff([...PERMISSIONS] as Permission[], { roles: ['founder'], userId });

/** Runs an export the way the controller does: one lazy transaction, the CSV collected in memory. */
async function exportOf(scope: TxScope, actorUserId: string, request: object, p: Principal) {
  const chunks: string[] = [];
  const result = await withTx(
    db,
    scope,
    userActor(actorUserId),
    (tx) => service.exportCsv(tx, scope, request, p, (c) => chunks.push(c)),
    { audit: 'lazy' },
  );
  return { result, csv: chunks.join('') };
}

const ids = (events: AuditEventDto[]) => events.map((e) => e.id);
const actions = (events: AuditEventDto[]) => events.map((e) => e.action);
const descending = (events: AuditEventDto[]) =>
  events.every((e, i) => i === 0 || BigInt(events[i - 1]!.id) > BigInt(e.id));

describe('search by person and by action, forward pages', () => {
  it('search by person and by action, forward pages', async () => {
    const { scope, users } = await seed(2);
    const [A, B] = users as [string, string];
    for (const action of ['memo.submitted', 'memo.submitted', 'memo.approved', 'memo.submitted']) {
      await write(scope, userActor(A), { action, entityType: 'memo', entityId: 'i1' });
    }
    for (let i = 0; i < 2; i += 1) {
      await write(scope, userActor(B), {
        action: 'memo.submitted',
        entityType: 'memo',
        entityId: 'i1',
      });
    }
    const byA = await service.list(scope, { actorId: A, limit: 10 });
    expect(byA).toHaveLength(4);
    expect(byA.every((e) => e.actorId === A)).toBe(true);
    expect(byA.every((e, i) => i === 0 || BigInt(byA[i - 1]!.id) < BigInt(e.id))).toBe(true);

    expect(await service.list(scope, { action: 'memo.submitted', limit: 10 })).toHaveLength(5);

    const firstTwo = await service.list(scope, { actorId: A, action: 'memo.submitted', limit: 2 });
    expect(firstTwo).toHaveLength(2);
    const next = await service.list(scope, {
      actorId: A,
      action: 'memo.submitted',
      afterId: firstTwo[1]!.id,
      limit: 2,
    });
    expect(ids(next)).toEqual([byA[3]!.id]);

    const later = new Date(Date.now() + 60_000);
    expect(await service.list(scope, { actorId: A, from: later, limit: 10 })).toEqual([]);
  }, 30_000);
});

describe('newest first with beforeId pages back without gaps or repeats', () => {
  it('newest first with beforeId pages back without gaps or repeats', async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    for (let i = 1; i <= 7; i += 1) {
      await write(scope, userActor(A), {
        action: `memo.e${i}`,
        entityType: 'memo',
        entityId: 'i2',
      });
    }
    const p1 = await service.list(scope, { actorId: A, order: 'desc', limit: 3 });
    expect(actions(p1)).toEqual(['memo.e7', 'memo.e6', 'memo.e5']);
    const p2 = await service.list(scope, {
      actorId: A,
      order: 'desc',
      beforeId: p1[2]!.id,
      limit: 3,
    });
    expect(actions(p2)).toEqual(['memo.e4', 'memo.e3', 'memo.e2']);
    const p3 = await service.list(scope, {
      actorId: A,
      order: 'desc',
      beforeId: p2[2]!.id,
      limit: 3,
    });
    expect(actions(p3)).toEqual(['memo.e1']);
    for (const page of [p1, p2, p3]) expect(descending(page)).toBe(true);
    const all = [...p1, ...p2, ...p3].map((e) => e.id);
    expect(new Set(all).size).toBe(7);
  });
});

describe("never another tenant's or another entity's events", () => {
  it("never another tenant's or another entity's events", async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    const other = await seed(0);
    const secondEntity = randomUUID();
    await withTx(db, scope, systemActor('x-s01-test'), (tx) =>
      tx.execute(sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${secondEntity}, ${scope.tenantId}, ${secondEntity}, ${`E-${secondEntity}`}, ${`E-${secondEntity}`},
                ${`E-${secondEntity}`}, false)`),
    );
    const secondScope = { tenantId: scope.tenantId, organizationId: secondEntity };
    await write(scope, userActor(A), {
      action: 'memo.submitted',
      entityType: 'memo',
      entityId: 'mine',
    });
    await write(other.scope, userActor(A), {
      action: 'memo.submitted',
      entityType: 'memo',
      entityId: 'other-tenant',
    });
    await write(other.scope, userActor(A), {
      action: 'x.other_tenant_only',
      entityType: 'memo',
      entityId: 'ot',
    });
    await write(secondScope, userActor(A), {
      action: 'memo.submitted',
      entityType: 'memo',
      entityId: 'other-entity',
    });
    await write(secondScope, userActor(A), {
      action: 'x.other_entity_only',
      entityType: 'memo',
      entityId: 'oe',
    });

    const listed = await service.list(scope, { action: 'memo.submitted', limit: 500 });
    expect(listed.map((e) => e.entityId)).toEqual(['mine']);
    const names = await service.listActions(scope);
    expect(names).toContain('memo.submitted');
    expect(names).not.toContain('x.other_tenant_only');
    expect(names).not.toContain('x.other_entity_only');
  });
});

describe('getEvent returns its own event, null otherwise', () => {
  it('getEvent returns its own event, null otherwise', async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    const other = await seed(0);
    await write(scope, userActor(A), {
      action: 'memo.submitted',
      entityType: 'memo',
      entityId: 'i4',
    });
    await write(other.scope, systemActor('x-s01-test'), {
      action: 'memo.submitted',
      entityType: 'memo',
      entityId: 'i4',
    });
    const [mine] = await service.list(scope, { entityType: 'memo', entityId: 'i4', limit: 1 });
    const [theirs] = await service.list(other.scope, {
      entityType: 'memo',
      entityId: 'i4',
      limit: 1,
    });

    const found = await service.getEvent(scope, mine!.id);
    expect(found?.event.hash).toBe(mine!.hash);
    expect(found?.event.id).toBe(mine!.id);
    expect(found?.approvalTypes.size).toBe(0);
    expect(await service.getEvent(scope, theirs!.id)).toBeNull();
    const lastId = BigInt(theirs!.id) > BigInt(mine!.id) ? theirs!.id : mine!.id;
    expect(await service.getEvent(scope, String(BigInt(lastId) + 1000n))).toBeNull();
  });
});

describe('record history is newest first and pages with beforeId', () => {
  it('record history is newest first and pages with beforeId', async () => {
    const { scope } = await seed(0);
    const actor = systemActor('x-s01-test');
    for (let i = 1; i <= 4; i += 1) {
      await write(scope, actor, { action: `memo.h${i}`, entityType: 'memo', entityId: 'h1' });
    }
    await write(scope, actor, { action: 'memo.h2-only', entityType: 'memo', entityId: 'h2' });
    const first = await service.list(scope, {
      entityType: 'memo',
      entityId: 'h1',
      order: 'desc',
      beforeId: AUDIT_ID_MAX,
      limit: 3,
    });
    expect(actions(first)).toEqual(['memo.h4', 'memo.h3', 'memo.h2']);
    const rest = await service.list(scope, {
      entityType: 'memo',
      entityId: 'h1',
      order: 'desc',
      beforeId: first[2]!.id,
      limit: 3,
    });
    expect(actions(rest)).toEqual(['memo.h1']);
  });
});

describe("action names are distinct, sorted and from the caller's entity only", () => {
  it("action names are distinct, sorted and from the caller's entity only", async () => {
    const { scope } = await seed(0);
    const secondEntity = randomUUID();
    await withTx(db, scope, systemActor('x-s01-test'), (tx) =>
      tx.execute(sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
        VALUES (${secondEntity}, ${scope.tenantId}, ${secondEntity}, ${`E-${secondEntity}`}, ${`E-${secondEntity}`},
                ${`E-${secondEntity}`}, false)`),
    );
    const actor = systemActor('x-s01-test');
    for (const action of ['b.two', 'a.one', 'a.one', 'c.three']) {
      await write(scope, actor, { action, entityType: 'memo', entityId: 'i6' });
    }
    await write({ tenantId: scope.tenantId, organizationId: secondEntity }, actor, {
      action: 'z.other',
      entityType: 'memo',
      entityId: 'i6',
    });
    const names = await service.listActions(scope);
    const mine = ['a.one', 'b.two', 'c.three', 'z.other'];
    expect(names.filter((n) => mine.includes(n))).toEqual(['a.one', 'b.two', 'c.three']);
  });
});

describe('an export writes the CSV newest first and leaves an audit_exports row and an audit.export event', () => {
  it('an export writes the CSV newest first and leaves an audit_exports row and an audit.export event', async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    for (let i = 1; i <= 3; i += 1) {
      await write(scope, userActor(A), { action: `memo.x${i}`, entityType: 'memo', entityId: 'x' });
    }
    const { result, csv } = await exportOf(
      scope,
      A,
      { entityType: 'memo', entityId: 'x' },
      staff(['audit.export'], { userId: A }),
    );
    expect(
      csv.startsWith(
        '\uFEFF"id","occurred_at","actor_kind","actor_id","actor_name","action","entity_type","entity_id","ip","correlation_id"\r\n',
      ),
    ).toBe(true);
    const lines = csv.split('\r\n').slice(1, -1);
    expect(lines.map((l) => /"(memo\.x\d)"/.exec(l)?.[1])).toEqual([
      'memo.x3',
      'memo.x2',
      'memo.x1',
    ]);
    expect(result).toMatchObject({ rowCount: 3, truncated: false });
    expect(result.exportId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const row = await withTx(
      db,
      scope,
      systemActor('x-s01-test'),
      (tx: DbTransaction) =>
        tx.execute<{ row_count: number; requested_by: string; filters: unknown }>(
          sql`SELECT row_count, requested_by, filters FROM app.audit_exports WHERE id = ${result.exportId}`,
        ),
      READ_ONLY,
    );
    expect(row.rows).toEqual([
      { row_count: 3, requested_by: A, filters: { entityType: 'memo', entityId: 'x' } },
    ]);
    const exported = await service.list(scope, {
      entityType: 'audit_export',
      entityId: result.exportId,
      limit: 5,
    });
    expect(exported.map((e) => e.action)).toEqual(['audit.export']);
    expect(exported[0]?.after).toMatchObject({ rowCount: 3, truncated: false });
    const inserted = await service.list(scope, {
      entityType: 'audit_exports',
      entityId: result.exportId,
      limit: 5,
    });
    expect(inserted.map((e) => e.action)).toEqual(['audit_exports.insert']);
  });
});

describe('an export stops at 50,000 rows and says it was truncated', () => {
  it('an export stops at 50,000 rows and says it was truncated', { timeout: 300_000 }, async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    const started = performance.now();
    for (let from = 1; from <= 50_001; from += 10_000) {
      const to = Math.min(from + 9_999, 50_001);
      await withTx(db, scope, systemActor('x-s01-bulk'), (tx) =>
        tx.execute(
          sql`SELECT audit.record('bulk.event', 'bulk', g::text, NULL, NULL, NULL) FROM generate_series(${from}::int, ${to}::int) g`,
        ),
      );
    }
    const seeded = performance.now();
    const { result, csv } = await exportOf(
      scope,
      A,
      { action: 'bulk.event' },
      staff(['audit.export'], { userId: A }),
    );
    const exported = performance.now();
    console.log(
      `I8: seeding 50,001 events took ${Math.round(seeded - started)} ms, the export ${Math.round(exported - seeded)} ms`,
    );
    expect(result).toMatchObject({ rowCount: 50_000, truncated: true });
    const parts = csv.split('\r\n');
    expect(parts).toHaveLength(50_002);
    expect(parts[1]).toContain('"bulk","50001"');
    const row = await withTx(
      db,
      scope,
      systemActor('x-s01-test'),
      (tx) =>
        tx.execute<{ row_count: number }>(
          sql`SELECT row_count FROM app.audit_exports WHERE id = ${result.exportId}`,
        ),
      READ_ONLY,
    );
    expect(row.rows[0]?.row_count).toBe(50_000);
  });
});

describe('page: newest first, nextCursor while raw rows remain, and the cursor continues without gaps', () => {
  it('page: newest first, nextCursor while raw rows remain, and the cursor continues without gaps', async () => {
    const { scope, users } = await seed(2);
    const [A, B] = users as [string, string];
    for (let i = 1; i <= 5; i += 1) {
      await write(scope, userActor(A), {
        action: `memo.p${i}`,
        entityType: 'memo',
        entityId: 'i11',
      });
    }
    const p1 = await service.page(scope, { actorId: A, limit: 2 });
    expect(actions(p1.items)).toEqual(['memo.p5', 'memo.p4']);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await service.page(scope, {
      actorId: A,
      limit: 2,
      beforeId: decodeAuditCursor(p1.nextCursor!)!,
    });
    expect(actions(p2.items)).toEqual(['memo.p3', 'memo.p2']);
    expect(p2.nextCursor).not.toBeNull();
    const p3 = await service.page(scope, {
      actorId: A,
      limit: 2,
      beforeId: decodeAuditCursor(p2.nextCursor!)!,
    });
    expect(actions(p3.items)).toEqual(['memo.p1']);
    expect(p3.nextCursor).toBeNull();

    for (let i = 1; i <= 4; i += 1) {
      await write(scope, userActor(B), {
        action: `memo.b${i}`,
        entityType: 'memo',
        entityId: 'i11',
      });
    }
    const b1 = await service.page(scope, { actorId: B, limit: 2 });
    const b2 = await service.page(scope, {
      actorId: B,
      limit: 2,
      beforeId: decodeAuditCursor(b1.nextCursor!)!,
    });
    expect(actions(b2.items)).toEqual(['memo.b2', 'memo.b1']);
    expect(b2.nextCursor).toBeNull();

    expect(decodeAuditCursor(encodeAuditCursor('123'))).toBe('123');
    expect(decodeAuditCursor('bm9wZQ')).toBeNull();
  });
});

describe('page and getEvent return the approval types of their own rows', () => {
  /** One published workflow for `documentType`, then one approved request of that type (H01 T19's recipe). */
  async function insertRequest(
    tx: DbTransaction,
    scope: TxScope,
    documentType: string,
    requester: string,
  ) {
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
              ${randomUUID()}, 'XS01-1', 'X-S01', '{}'::jsonb, decode(repeat('00', 32), 'hex'), '{}'::jsonb,
              ${requester}, ARRAY[]::uuid[], 'approved', 1, now())
      RETURNING id`);
    return request.rows[0]!.id;
  }

  it('page and getEvent return the approval types of their own rows', async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    const LR = await withTx(db, scope, systemActor('x-s01-test'), (tx) =>
      insertRequest(tx, scope, 'leave_request', A),
    );
    await write(scope, systemActor('x-s01-test'), {
      action: 'approval_actions.insert',
      entityType: 'approval_actions',
      entityId: 'i12-a',
      after: { request_id: LR },
    });
    await write(scope, systemActor('x-s01-test'), {
      action: 'memo.submitted',
      entityType: 'memo',
      entityId: 'i12',
    });

    const approvals = await service.page(scope, { entityType: 'approval_actions', limit: 5 });
    expect(approvals.approvalTypes).toEqual(new Map([[LR, 'leave_request']]));
    const found = await service.getEvent(scope, approvals.items[0]!.id);
    expect(found?.approvalTypes).toEqual(new Map([[LR, 'leave_request']]));
    const memos = await service.page(scope, { entityType: 'memo', limit: 5 });
    expect(memos.approvalTypes.size).toBe(0);
  });
});

describe('a cell a spreadsheet would run as a formula gets an apostrophe', () => {
  it('a cell a spreadsheet would run as a formula gets an apostrophe', async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    await write(scope, userActor(A), {
      action: 'memo.formula',
      entityType: 'memo',
      entityId: '=1+2',
    });
    const { csv } = await exportOf(
      scope,
      A,
      { action: 'memo.formula' },
      staff(['audit.export'], { userId: A }),
    );
    expect(csv).toContain(`"'=1+2"`);
  });
});

describe('cost figures stay hidden in exports', () => {
  it('cost figures stay hidden in exports', async () => {
    const { scope, users } = await seed(1);
    const [A] = users as [string];
    await write(scope, userActor(A), {
      action: 'quotation_lines.update',
      entityType: 'quotation_lines',
      entityId: 'q-1',
      before: { unit_cost: '700.00' },
      after: { unit_cost: '712.34' },
    });
    for (const p of [staff(['audit.export'], { userId: A }), founder(A)]) {
      const { csv } = await exportOf(scope, A, { entityType: 'quotation_lines' }, p);
      expect(csv).toContain('"q-1"');
      expect(csv).not.toContain('700.00');
      expect(csv).not.toContain('712.34');
    }
  });
});
