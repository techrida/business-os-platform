// Every audit read path returns rows only through the People and cost deny filters (unit X-S01; P7-PLAN 5e rows 1
// and 2, RESOLUTIONS-R3 R-13 and R-39): the real AuditController over the real AuditService and a real database
// (needs Docker). Audit rows are written for every People and payroll record type and for approval requests of a
// People and a non-People document type; no employee table is needed.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/audit-people-paths.test.ts
import { randomUUID } from 'node:crypto';

import { type AuditPageDto, PERMISSIONS, type Permission, type Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../authz/principal';
import type { Db, DbTransaction } from '../db/db.module';
import { systemActor, type TxScope, withTx } from '../db/tx';
import { AuditController } from './audit.controller';
import { type AuditRecordInput, AuditService } from './audit.service';
import { PEOPLE_AUDIT_RECORD_TYPES, PEOPLE_AUDIT_RULES } from './people-redaction';

let scopeNow: TxScope = { tenantId: '', organizationId: '' };
let principalNow: Principal | undefined;
vi.mock('../tenancy/request-context', () => ({
  ctx: () => ({ ...scopeNow, correlationId: 'corr-p' }),
  currentPrincipal: () => principalNow,
}));

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let service: AuditService;
let controller: AuditController;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 5 });
  db = drizzle({ client: appPool });
  service = new AuditService(db);
  controller = new AuditController(service, db);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

const types = [...PEOPLE_AUDIT_RECORD_TYPES].sort();
const res = { set: vi.fn() };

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
const auditOnly = (userId: string) => staff(['audit.read', 'audit.export'], { userId, roles: [] });
const founder = (userId: string) =>
  staff([...PERMISSIONS] as Permission[], { roles: ['founder'], userId });

const write = (s: TxScope, job: string, e: AuditRecordInput) =>
  withTx(db, s, systemActor(job), (tx) => service.record(tx, e));

/** A tenant, its default entity and one staff user (the requester of approval requests and of exports). */
async function seedTenant(): Promise<{ scope: TxScope; u: string }> {
  const tenant = await createTenantWithEntity(appPool);
  const { userId } = await createStaffUser(appPool, { ...tenant, roleKeys: [] });
  return { scope: { tenantId: tenant.tenantId, organizationId: tenant.organizationId }, u: userId };
}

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
            ${randomUUID()}, 'XS01-P', 'X-S01', '{}'::jsonb, decode(repeat('00', 32), 'hex'), '{}'::jsonb,
            ${requester}, ARRAY[]::uuid[], 'approved', 1, now())
    RETURNING id`);
  return request.rows[0]!.id;
}

/** The images of a People type event, with the rule's row-test column when the rule has one. */
function typeImages(type: string): {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
} {
  const rowTest = PEOPLE_AUDIT_RULES.get(type)?.rowTest;
  const extra =
    type === 'posting_events'
      ? { source_type: 'salary_payout', payload: { components: [{ key: 'salary' }] } }
      : rowTest === undefined
        ? {}
        : { [rowTest.column]: rowTest.value };
  return { before: { secret: `B-${type}`, ...extra }, after: { secret: `A-${type}`, ...extra } };
}

/** Follows nextCursor from `first` until it is null; returns every page. */
async function follow(first: AuditPageDto, next: (cursor: string) => Promise<AuditPageDto>) {
  const pages = [first];
  while (pages.at(-1)!.nextCursor !== null) {
    if (pages.length === 20) throw new Error('nextCursor never became null');
    pages.push(await next(pages.at(-1)!.nextCursor!));
  }
  return pages;
}

describe('the four read paths and the deny filter', () => {
  let u = '';
  let scope: TxScope;
  /** entity type and entity id of every seeded event, by entity id, with its audit id. */
  const seeded = new Map<string, { entityType: string; entityId: string; id: string }>();
  let LR = '';
  let visibleIds: string[] = [];
  let sensitiveIds: string[] = [];
  let founderIds: string[] = [];
  let nobodyIds: string[] = [];

  beforeAll(async () => {
    ({ scope, u } = await seedTenant());
    const { LR: lr, QR } = await withTx(db, scope, systemActor('x-s01-test'), async (tx) => ({
      LR: await insertRequest(tx, scope, 'leave_request', u),
      QR: await insertRequest(tx, scope, 'quotation', u),
    }));
    LR = lr;
    for (const type of types) {
      await write(scope, 'x-s01-test', {
        action: `${type}.update`,
        entityType: type,
        entityId: `p-${type}`,
        ...typeImages(type),
      });
    }
    const approvals: AuditRecordInput[] = [
      {
        action: 'approvals.submit',
        entityType: 'approval_request',
        entityId: LR,
        after: {
          status: 'pending',
          documentType: 'leave_request',
          documentId: 'p-leave-1',
          steps: [],
        },
      },
      {
        action: 'approval_actions.insert',
        entityType: 'approval_actions',
        entityId: 'p-approval-3',
        after: { request_id: LR, comment: 'S-comment' },
      },
      {
        action: 'approval_requests.insert',
        entityType: 'approval_requests',
        entityId: 'p-approval-2',
        after: { document_type: 'leave_request', snapshot: { reason: 'S-snapshot' } },
      },
      {
        action: 'approval_actions.insert',
        entityType: 'approval_actions',
        entityId: 'p-approval-orphan',
        after: { request_id: randomUUID() },
      },
      {
        action: 'approval_actions.insert',
        entityType: 'approval_actions',
        entityId: 'p-approval-q',
        after: { request_id: QR },
      },
      { action: 'memo.submitted', entityType: 'memo', entityId: 'p-memo' },
    ];
    for (const e of approvals) await write(scope, 'x-s01-test', e);

    const raw = await service.list(scope, { limit: 500 });
    for (const e of raw)
      seeded.set(e.entityId, { entityType: e.entityType, entityId: e.entityId, id: e.id });
    visibleIds = ['p-memo', 'p-approval-q'];
    const ruled = types.filter((t) => PEOPLE_AUDIT_RULES.has(t)).map((t) => `p-${t}`);
    const unruled = types.filter((t) => !PEOPLE_AUDIT_RULES.has(t)).map((t) => `p-${t}`);
    founderIds = [...ruled, LR, 'p-approval-3', 'p-approval-2'];
    nobodyIds = [...unruled, 'p-approval-orphan'];
    sensitiveIds = [...founderIds, ...nobodyIds];
    for (const id of [...visibleIds, ...sensitiveIds]) {
      if (!seeded.has(id)) throw new Error(`seeded event ${id} not found`);
    }
  }, 180_000);

  const entityIdsOf = (page: { items: { entityId: string }[] }) =>
    page.items.map((e) => e.entityId);

  it('an audit-only reader gets no People, payroll or approval row from list, detail, history or export', async () => {
    scopeNow = scope;
    principalNow = auditOnly(u);

    const listed = entityIdsOf(await controller.list({ limit: '500' }));
    for (const id of sensitiveIds) expect(listed, id).not.toContain(id);
    for (const id of visibleIds) expect(listed, id).toContain(id);

    for (const id of sensitiveIds) {
      await expect(controller.event(seeded.get(id)!.id), id).rejects.toBeInstanceOf(
        NotFoundException,
      );
    }
    for (const id of visibleIds) {
      await expect(controller.event(seeded.get(id)!.id)).resolves.toMatchObject({ entityId: id });
    }

    for (const id of sensitiveIds) {
      const { entityType, entityId } = seeded.get(id)!;
      expect((await controller.history({ entityType, entityId })).items, id).toEqual([]);
    }
    const q = await controller.history({
      entityType: 'approval_actions',
      entityId: 'p-approval-q',
    });
    expect(entityIdsOf(q)).toEqual(['p-approval-q']);

    const csv = await controller.export({}, res as never);
    for (const id of visibleIds) expect(csv).toContain(`"${id}"`);
    for (const id of sensitiveIds) expect(csv, id).not.toContain(`"${id}"`);
    for (const text of ['A-', 'B-', 'S-snapshot', 'S-comment']) expect(csv).not.toContain(text);
  });

  it('the Founder gets the ruled and classified rows from the same four paths, never an unruled type or an unknown request', async () => {
    scopeNow = scope;
    principalNow = founder(u);

    const listed = entityIdsOf(await controller.list({ limit: '500' }));
    for (const id of [...founderIds, ...visibleIds]) expect(listed, id).toContain(id);
    for (const id of nobodyIds) expect(listed, id).not.toContain(id);

    for (const id of founderIds) {
      await expect(controller.event(seeded.get(id)!.id), id).resolves.toMatchObject({
        entityId: id,
      });
    }
    for (const id of nobodyIds) {
      await expect(controller.event(seeded.get(id)!.id), id).rejects.toBeInstanceOf(
        NotFoundException,
      );
    }

    for (const id of founderIds) {
      const { entityType, entityId } = seeded.get(id)!;
      expect((await controller.history({ entityType, entityId })).items, id).toHaveLength(1);
    }
    for (const id of nobodyIds) {
      const { entityType, entityId } = seeded.get(id)!;
      expect((await controller.history({ entityType, entityId })).items, id).toEqual([]);
    }

    const csv = await controller.export({}, res as never);
    for (const id of founderIds) expect(csv, id).toContain(`"${id}"`);
    for (const id of nobodyIds) expect(csv, id).not.toContain(`"${id}"`);
  });
});

describe('newest-first paging across withheld rows (R-39)', () => {
  const withheld = (n: string): AuditRecordInput => ({
    action: `${types[0]}.update`,
    entityType: types[0]!,
    entityId: `w-${n}`,
    ...typeImages(types[0]!),
  });

  it('a withheld row at the page boundary does not end the list', async () => {
    const { scope, u } = await seedTenant();
    const job = 'x-s01-p3';
    for (const v of ['v1', 'v2', 'v3', 'v4'])
      await write(scope, job, { action: 'memo.p3', entityType: 'memo', entityId: v });
    await write(scope, job, withheld('p3'));
    for (const v of ['v5', 'v6'])
      await write(scope, job, { action: 'memo.p3', entityType: 'memo', entityId: v });
    scopeNow = scope;
    principalNow = auditOnly(u);

    const query = { order: 'desc', actorId: 'system:x-s01-p3', limit: '3' };
    const first = await controller.list(query);
    expect(first.items.map((e) => e.entityId)).toEqual(['v6', 'v5']);
    expect(first.nextCursor).not.toBeNull();
    const pages = await follow(first, (cursor) => controller.list({ ...query, cursor }));
    expect(pages.map((p) => p.items.map((e) => e.entityId))).toEqual([
      ['v6', 'v5'],
      ['v4', 'v3', 'v2'],
      ['v1'],
    ]);
    expect(pages.at(-1)!.nextCursor).toBeNull();
  });

  it('a page where every row is withheld still offers the next page', async () => {
    const { scope, u } = await seedTenant();
    const job = 'x-s01-p4';
    await write(scope, job, { action: 'memo.p4', entityType: 'memo', entityId: 'v1' });
    for (const n of ['1', '2', '3']) await write(scope, job, withheld(`p4-${n}`));
    scopeNow = scope;
    principalNow = auditOnly(u);

    const query = { order: 'desc', actorId: 'system:x-s01-p4', limit: '3' };
    const first = await controller.list(query);
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    const second = await controller.list({ ...query, cursor: first.nextCursor! });
    expect(second.items.map((e) => e.entityId)).toEqual(['v1']);
    expect(second.nextCursor).toBeNull();
  });

  it('record history follows its cursor across a fully withheld page', async () => {
    const { scope, u } = await seedTenant();
    const { Q5, L5 } = await withTx(db, scope, systemActor('x-s01-test'), async (tx) => ({
      Q5: await insertRequest(tx, scope, 'quotation', u),
      L5: await insertRequest(tx, scope, 'leave_request', u),
    }));
    const record = { entityType: 'approval_actions', entityId: 'p5-a' };
    await write(scope, 'x-s01-p5', {
      action: 'approval_actions.insert',
      ...record,
      after: { request_id: Q5 },
    });
    for (let i = 0; i < 3; i += 1) {
      await write(scope, 'x-s01-p5', {
        action: 'approval_actions.insert',
        ...record,
        after: { request_id: L5 },
      });
    }
    scopeNow = scope;

    principalNow = auditOnly(u);
    const first = await controller.history({ ...record, limit: '3' });
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    const second = await controller.history({ ...record, limit: '3', cursor: first.nextCursor! });
    expect(second.items.map((e) => e.after)).toEqual([{ request_id: Q5 }]);
    expect(second.nextCursor).toBeNull();

    principalNow = founder(u);
    expect((await controller.history({ ...record, limit: '3' })).items).toHaveLength(3);
  });
});

describe('export receipts and the deny filter', () => {
  it('a receipt whose filters name a People type or approval rows is withheld like the rows it names', async () => {
    const { scope, u } = await seedTenant();
    const ruled = types.find((t) => PEOPLE_AUDIT_RULES.has(t))!;
    const unruled = types.find((t) => !PEOPLE_AUDIT_RULES.has(t));
    scopeNow = scope;
    principalNow = founder(u);
    const named = [
      { entityType: ruled, entityId: `r-${ruled}` },
      { action: `${ruled}.update` },
      { entityType: 'approval_actions', entityId: 'r-approval' },
      ...(unruled === undefined ? [] : [{ entityType: unruled }]),
    ];
    for (const body of [...named, { entityType: 'memo', entityId: 'r-memo' }])
      await controller.export(body, res as never);

    const receipts = async () =>
      (await controller.list({ limit: '500' })).items.filter((e) =>
        ['audit_export', 'audit_exports'].includes(e.entityType),
      );
    const text = (items: unknown[]) => JSON.stringify(items);

    principalNow = auditOnly(u);
    const seen = await receipts();
    expect(seen).toHaveLength(2);
    expect(text(seen)).toContain('r-memo');
    for (const id of [ruled, 'r-approval', ...(unruled === undefined ? [] : [unruled])])
      expect(text(seen), id).not.toContain(id);

    principalNow = founder(u);
    const all = await receipts();
    expect(text(all)).toContain(`r-${ruled}`);
    expect(text(all)).toContain('r-approval');
    if (unruled !== undefined) expect(text(all)).not.toContain(unruled);
  });
});

describe('linked document events through list, detail, history, and export (H07)', () => {
  it('hides employee_document kernel/service events unless caller holds employee.document.restricted.read at all while keeping non-People owners', async () => {
    const { scope, u } = await seedTenant();
    const { empDocId, empDocVersionId, memoDocId } = await withTx(
      db,
      scope,
      systemActor('x-s01-h07-seed'),
      async (tx) => {
        const typeRow = await tx.execute<{ id: string }>(sql`INSERT INTO app.employee_document_types
            (tenant_id, organization_id, name)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'H07 Audit Type') RETURNING id`);
        const empRow = await tx.execute<{ id: string }>(sql`INSERT INTO app.employees
            (tenant_id, organization_id, employee_no, user_id, legal_name, status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'E-H07-A', ${u}, 'H07 Audit', 'active') RETURNING id`);
        const empDocRowId = randomUUID();
        const empKernelDoc = await tx.execute<{ id: string }>(sql`INSERT INTO app.documents
            (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'employee_document', ${empDocRowId}) RETURNING id`);
        const empVersion = await tx.execute<{ id: string }>(sql`INSERT INTO app.document_versions
            (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key, status, uploaded_by)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${empKernelDoc.rows[0]!.id}, 1, 'secret-passport.pdf', 'application/pdf', 12, ${`${scope.tenantId}/k1`}, 'clean', ${u}) RETURNING id`);
        await tx.execute(sql`INSERT INTO app.employee_documents
            (id, tenant_id, organization_id, employee_id, document_id, doc_type_id, visibility, added_by)
          VALUES (${empDocRowId}, ${scope.tenantId}, ${scope.organizationId}, ${empRow.rows[0]!.id}, ${empKernelDoc.rows[0]!.id}, ${typeRow.rows[0]!.id}, 'hr_only', ${u})`);

        const memoDoc = await tx.execute<{ id: string }>(sql`INSERT INTO app.documents
            (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, 'test_memo', ${randomUUID()}) RETURNING id`);
        return {
          empDocId: empKernelDoc.rows[0]!.id,
          empDocVersionId: empVersion.rows[0]!.id,
          memoDocId: memoDoc.rows[0]!.id,
        };
      },
    );
    await write(scope, 'x-s01-h07', {
      action: 'document.download',
      entityType: 'document_version',
      entityId: empDocVersionId,
      meta: { filename: 'secret-passport.pdf' },
    });

    const listedRaw = await service.list(scope, { limit: 500 });
    const empTrigger = listedRaw.find(
      (e) => e.entityType === 'documents' && e.entityId === empDocId,
    )!;
    const empVerTrigger = listedRaw.find(
      (e) => e.entityType === 'document_versions' && e.entityId === empDocVersionId,
    )!;
    const empServiceEvt = listedRaw.find(
      (e) => e.entityType === 'document_version' && e.entityId === empDocVersionId,
    )!;
    const memoTrigger = listedRaw.find(
      (e) => e.entityType === 'documents' && e.entityId === memoDocId,
    )!;
    expect(empTrigger).toBeDefined();
    expect(empVerTrigger).toBeDefined();
    expect(empServiceEvt).toBeDefined();
    expect(memoTrigger).toBeDefined();

    scopeNow = scope;
    // Even a caller with `employee.document.read` at `all` + `documents.read` at `all` + `restricted` at `own` is denied.
    principalNow = staff(
      ['audit.read', 'audit.export', 'documents.read', 'employee.document.read'],
      {
        userId: u,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        grants: new Map<Permission, Scope>([
          ['audit.read', 'all'],
          ['audit.export', 'all'],
          ['documents.read', 'all'],
          ['employee.document.read', 'all'],
          ['employee.document.restricted.read', 'own'],
        ]),
      },
    );

    const restrictedList = (await controller.list({ order: 'desc', limit: '500' })).items.map(
      (e) => e.id,
    );
    expect(restrictedList).toContain(memoTrigger.id);
    expect(restrictedList).not.toContain(empTrigger.id);
    expect(restrictedList).not.toContain(empVerTrigger.id);
    expect(restrictedList).not.toContain(empServiceEvt.id);

    await expect(controller.event(memoTrigger.id)).resolves.toMatchObject({ id: memoTrigger.id });
    await expect(controller.event(empTrigger.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.event(empVerTrigger.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.event(empServiceEvt.id)).rejects.toBeInstanceOf(NotFoundException);

    expect(
      (await controller.history({ entityType: 'documents', entityId: empDocId })).items,
    ).toEqual([]);
    expect(
      (await controller.history({ entityType: 'documents', entityId: memoDocId })).items.map(
        (e) => e.id,
      ),
    ).toEqual([memoTrigger.id]);

    const deniedCsv = await controller.export({}, res as never);
    expect(deniedCsv).toContain(memoDocId);
    expect(deniedCsv).not.toContain(empDocId);
    expect(deniedCsv).not.toContain(empDocVersionId);

    // Restricted HR reader at `all` sees all three employee-document events across list, detail, history, and export.
    principalNow = {
      ...founder(u),
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
    };
    const founderList = (await controller.list({ limit: '500' })).items.map((e) => e.id);
    expect(founderList).toEqual(
      expect.arrayContaining([empTrigger.id, empVerTrigger.id, empServiceEvt.id, memoTrigger.id]),
    );
    await expect(controller.event(empServiceEvt.id)).resolves.toMatchObject({
      id: empServiceEvt.id,
    });
    expect(
      (await controller.history({ entityType: 'documents', entityId: empDocId })).items.map(
        (e) => e.id,
      ),
    ).toEqual([empTrigger.id]);
    const founderCsv = await controller.export({}, res as never);
    expect(founderCsv).toContain(empDocId);
    expect(founderCsv).toContain(empDocVersionId);
  });
});
