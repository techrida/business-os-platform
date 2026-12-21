// Integration tests of the files shared with an RFQ's invited vendors (unit S03) on a real Postgres (Testcontainers,
// needs Docker). Real: migrations as bos_owner, queries as bos_app, RfqAttachmentsService, SourcingService.createRfq
// (which copies the request files marked "Share with vendors"), DocumentsService with the real RfqOwnerPolicy and
// AuditService. Faked: authz.assert, notify, the role directory, settings, the request context. Documents and
// versions are inserted with SQL in the scan state each test needs.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/sourcing/rfq-attachments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createCostCenter,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks } from '../../../platform/documents/signed-link';
import type { StorageAdapter } from '../../../platform/documents/storage.adapter';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { RfqAttachmentsService } from './rfq-attachments.service';
import { drizzleRfqHeadLoader, RfqOwnerPolicy } from './rfq-owner.policy';
import { SourcingService } from './sourcing.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');
const DEADLINE = '2026-11-20T10:00:00+05:45';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let scopeA: TxScope;
let deptA = '';
let procId = '';
let approverId = '';
let service: SourcingService;
let files: RfqAttachmentsService;
let documents: DocumentsService;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const principalNow = (): Principal => ({
  userId: procId,
  zitadelUserId: `z-${procId}`,
  ...scopeA,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: ['procurement'],
  departmentId: null,
  status: 'active',
  grants: grantsOf('procurement'),
});
const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: procId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};

const exec = (scope: TxScope, q: ReturnType<typeof sql>) =>
  withTx(db, scope, systemActor('test'), (tx) => tx.execute(q));

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  procId = (
    await createStaffUser(appPool, {
      ...scopeA,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['procurement'],
    })
  ).userId;
  approverId = (
    await createStaffUser(appPool, {
      ...scopeA,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['management'],
    })
  ).userId;
  deptA = (await createDepartment(appPool, scopeA)).departmentId;

  const audit = new AuditService(db);
  const notify = { notifyUser: vi.fn(), notifyRole: vi.fn() };
  const directory = {
    userIdsWithRole: vi.fn(() => Promise.resolve([])),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };
  service = new SourcingService(
    db,
    new ApprovalsService(db, audit, notify, directory, caller, () => now),
    audit,
    new NumberingService(),
    new MoneyService(db, {} as never),
    { get: () => Promise.resolve(3) } as never,
    caller,
    () => now,
  );
  documents = new DocumentsService(
    db,
    {} as StorageAdapter,
    new SignedLinks('an-integration-test-secret-of-32-plus-chars', {
      claim: () => Promise.resolve(true),
    }),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    { assert: vi.fn() },
    audit,
  );
  documents.registerOwner(new RfqOwnerPolicy(drizzleRfqHeadLoader(db)));
  files = new RfqAttachmentsService(db, audit, documents, caller);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------------------- helpers

async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}
const codeOf = (e: HttpException) => (e.getResponse() as { code?: string }).code;

let panSeq = 0;
/** An approved vendor with an account in entity A. */
async function vendor(): Promise<string> {
  const { partyId } = await createParty(appPool, {
    tenantId: scopeA.tenantId,
    kind: 'vendor',
    organizationId: scopeA.organizationId,
  });
  const name = `Vendor ${partyId.slice(0, 6)}`;
  const pan = String(300_000_000 + (panSeq += 1));
  await exec(
    scopeA,
    sql`UPDATE app.parties SET legal_name = ${name}, pan_vat_no = ${pan}
        WHERE tenant_id = ${scopeA.tenantId} AND id = ${partyId}`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${partyId}, ${scopeA.tenantId}, 'approved', ${procId}, ${approverId})`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${partyId})`,
  );
  return partyId;
}

/** A dept_approved request with one line. */
async function deptApprovedPr(): Promise<string> {
  const id = randomUUID();
  await exec(
    scopeA,
    sql`INSERT INTO app.purchase_requests (id, tenant_id, organization_id, request_type, department_id,
          requester_user_id, cost_center_id, justification, required_by, budget_code, currency)
        VALUES (${id}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'goods', ${deptA}, ${procId},
                ${(await createCostCenter(appPool, scopeA)).costCenterId}, 'Laptops', '2026-12-01',
                'IT-2083', 'NPR')`,
  );
  await exec(
    scopeA,
    sql`INSERT INTO app.purchase_request_lines (tenant_id, organization_id, purchase_request_id, line_no,
          description, uom, quantity, estimated_unit_price, estimated_amount)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${id}, 1, 'Laptop', 'pcs', 1, 100000, 100000)`,
  );
  await exec(
    scopeA,
    sql`UPDATE app.purchase_requests SET status = 'dept_approved', fx_rate = 1, estimated_total = 100000,
          estimated_total_npr = 100000, number = ${`PR-F-${id.slice(0, 8)}`} WHERE id = ${id}`,
  );
  return id;
}

/** An open RFQ on a new request, through SourcingService.createRfq; returns the RFQ and request ids. */
async function openRfq(prId?: string): Promise<{ rfqId: string; prId: string }> {
  const pr = prId ?? (await deptApprovedPr());
  const rfq = await service.createRfq(
    { purchaseRequestId: pr, deadline: DEADLINE, vendorIds: [await vendor()] },
    randomUUID(),
  );
  return { rfqId: rfq.id, prId: pr };
}

/** A document of `ownerType` on `ownerId` with one version in `status`. */
async function cleanDoc(
  ownerType: string,
  ownerId: string,
  status = 'clean',
  filename = 'spec.pdf',
): Promise<string> {
  const { rows } = await exec(
    scopeA,
    sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${ownerType}, ${ownerId}) RETURNING id`,
  );
  const documentId = (rows[0] as { id: string }).id;
  await exec(
    scopeA,
    sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
          declared_mime, size_bytes, storage_key, status)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${documentId}, 1, ${filename},
                'application/pdf', 1024, ${`${scopeA.tenantId}/${randomUUID()}`}, ${status})`,
  );
  return documentId;
}

/** A file of the request, marked "Share with vendors" or not. */
async function prShare(prId: string, documentId: string, share: boolean): Promise<void> {
  await exec(
    scopeA,
    sql`INSERT INTO app.purchase_request_attachments (tenant_id, organization_id, purchase_request_id,
          document_id, kind, share_with_vendors, added_by)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${prId}, ${documentId}, 'specification',
                ${share}, ${procId})`,
  );
}

async function auditOf(rfqId: string, action: string) {
  const { rows } = await ownerPool.query<{ before: unknown; after: unknown }>(
    'SELECT before, after FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [rfqId, action],
  );
  return rows;
}

async function removedAt(documentId: string): Promise<Date | null> {
  const { rows } = await ownerPool.query<{ removed_at: Date | null }>(
    'SELECT removed_at FROM app.documents WHERE id = $1',
    [documentId],
  );
  return rows[0]!.removed_at;
}

// ------------------------------------------------------------------------------------------------ tests

describe('sharing', () => {
  let rfqId = '';
  let rfqFile = '';
  let rfqFileAttachment = '';

  it('shares an RFQ file and lists it with its scan state', async () => {
    ({ rfqId } = await openRfq());
    rfqFile = await cleanDoc('rfq', rfqId);
    const view = await files.link(rfqId, { documentId: rfqFile }, randomUUID());
    rfqFileAttachment = view.id;

    const list = await files.list(rfqId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: view.id,
      documentId: rfqFile,
      filename: 'spec.pdf',
      scanStatus: 'clean',
      fromPurchaseRequest: false,
    });
    expect(await auditOf(rfqId, 'procurement.rfq.file_shared')).toEqual([
      {
        before: null,
        after: { attachmentId: view.id, documentId: rfqFile, fromPurchaseRequest: false },
      },
    ]);
  });

  it('refuses a file of another record', async () => {
    const { rfqId: otherRfq, prId } = await openRfq();
    const ofOtherRfq = await cleanDoc('rfq', otherRfq);
    const notShared = await cleanDoc('purchase_request', prId);
    await prShare(prId, notShared, false);
    for (const attempt of [
      files.link(rfqId, { documentId: ofOtherRfq }, randomUUID()),
      files.link(otherRfq, { documentId: notShared }, randomUUID()),
    ]) {
      const e = await httpErrorOf(attempt);
      expect([e.getStatus(), codeOf(e)]).toEqual([400, 'bad_request']);
    }
  });

  it('refuses an infected file', async () => {
    const infected = await cleanDoc('rfq', rfqId, 'infected');
    const e = await httpErrorOf(files.link(rfqId, { documentId: infected }, randomUUID()));
    expect([e.getStatus(), codeOf(e)]).toEqual([409, 'document_infected']);
  });

  it('refuses the same file twice', async () => {
    const e = await httpErrorOf(files.link(rfqId, { documentId: rfqFile }, randomUUID()));
    expect([e.getStatus(), codeOf(e)]).toEqual([409, 'conflict']);
  });

  it('the generic file routes cannot remove an RFQ file', async () => {
    const who = {
      scope: scopeA,
      actor: { kind: 'user' as const, id: procId, correlationId: randomUUID() },
    };
    const e = await httpErrorOf(documents.remove(rfqFile, { who }));
    expect([e.getStatus(), codeOf(e)]).toEqual([409, 'conflict']);
    expect(await removedAt(rfqFile)).toBeNull();
    expect((await files.list(rfqId)).map((f) => f.documentId)).toEqual([rfqFile]);
  });

  it('removing an RFQ file removes the document', async () => {
    await files.remove(rfqId, rfqFileAttachment, randomUUID());
    expect(await files.list(rfqId)).toEqual([]);
    expect(await removedAt(rfqFile)).not.toBeNull();
    expect(await auditOf(rfqId, 'procurement.rfq.file_removed')).toEqual([
      {
        before: {
          attachmentId: rfqFileAttachment,
          documentId: rfqFile,
          fromPurchaseRequest: false,
        },
        after: null,
      },
    ]);
  });

  it('takes no file change once the RFQ is not open', async () => {
    const { rfqId: id } = await openRfq();
    const shared = await files.link(id, { documentId: await cleanDoc('rfq', id) }, randomUUID());
    const later = await cleanDoc('rfq', id);
    await exec(scopeA, sql`UPDATE app.rfqs SET status = 'closed' WHERE id = ${id}`);
    for (const attempt of [
      () => files.link(id, { documentId: later }, randomUUID()),
      () => files.remove(id, shared.id, randomUUID()),
    ]) {
      const e = await httpErrorOf(attempt());
      expect([e.getStatus(), codeOf(e)]).toEqual([409, 'invalid_transition']);
    }
  });
});

describe('request files', () => {
  let rfqId = '';
  let prId = '';
  let sharedDoc = '';

  it('opening an RFQ shares the request files marked Share with vendors', async () => {
    prId = await deptApprovedPr();
    sharedDoc = await cleanDoc('purchase_request', prId, 'clean', 'drawing.pdf');
    await prShare(prId, sharedDoc, true);
    await prShare(prId, await cleanDoc('purchase_request', prId, 'clean', 'budget.xlsx'), false);
    ({ rfqId } = await openRfq(prId));

    const list = await files.list(rfqId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      documentId: sharedDoc,
      filename: 'drawing.pdf',
      fromPurchaseRequest: true,
    });
  });

  it('removing a request file un-shares it and keeps it on the request', async () => {
    const [shared] = await files.list(rfqId);
    await files.remove(rfqId, shared!.id, randomUUID());
    expect(await files.list(rfqId)).toEqual([]);
    expect(await removedAt(sharedDoc)).toBeNull();
    const { rowCount } = await ownerPool.query(
      'SELECT 1 FROM app.purchase_request_attachments WHERE purchase_request_id = $1 AND document_id = $2',
      [prId, sharedDoc],
    );
    expect(rowCount).toBe(1);
  });
});
