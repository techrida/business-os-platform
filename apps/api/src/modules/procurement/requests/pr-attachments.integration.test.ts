// Integration tests of the files of a purchase request (unit S01) on a real Postgres (Testcontainers, needs Docker).
// Real: migrations as bos_owner, queries as bos_app (so the 0700 checks and its row-level security run),
// PurchaseRequestAttachmentsService, a real DocumentsService with the purchase_request owner policy and its real
// loader, PurchaseRequestsService and the real ApprovalsService (submit, and the approval context of A12). Faked:
// notify, the user directory, the request context, and authz.assert, which still runs the real pure can() on a fake
// principal. Documents are inserted with SQL as the upload would leave them (one version, its scan status given).
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/requests/pr-attachments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type AccessScope,
  type CreatePurchaseRequestBody,
  type DocumentVersionStatus,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  createCostCenter,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
  documents,
  purchaseRequestAttachments,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { tenantScopedPool, type Db } from '../../../platform/db/db.module';
import { runWithTenantScope } from '../../../platform/db/tenant-scope';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import {
  EMERGENCY_REVIEW_DOCUMENT_TYPE,
  EMERGENCY_REVIEW_WORKFLOW_SPEC,
} from '../receipts/emergency-review';
import { PurchaseRequestAttachmentsService } from './pr-attachments.service';
import {
  drizzlePurchaseRequestHeadLoader,
  PURCHASE_REQUEST_OWNER_TYPE,
  PurchaseRequestOwnerPolicy,
} from './purchase-request-owner.policy';
import {
  PURCHASE_REQUEST_DOCUMENT_TYPE,
  PURCHASE_REQUEST_WORKFLOW_SPEC,
} from './purchase-request.rules';
import { PurchaseRequestSubject } from './purchase-request.subject';
import { PurchaseRequestsService } from './purchase-requests.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const now = new Date('2026-11-09T04:00:00Z');

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
/** The real app role (row-level security applies), for the tests that read under a tenant scope (X-T06). */
let rlsPool: Pool;
let db: Db;
let root: string;
let scopeA: TxScope;
let requests: PurchaseRequestsService;
let service: PurchaseRequestAttachmentsService;
let docs: DocumentsService;

/** Real staff users of entity A. `req` and `other` raise requests, `head` heads `dept`, `proc` reads all. */
const U = { req: '', other: '', head: '', mgmt: '', proc: '', admin: '' };
let dept = '';
let center = '';
const roles: Partial<Record<RoleKey, string[]>> = {};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

const current: {
  userId: string;
  role: RoleKey;
  grants: ReadonlyMap<Permission, AccessScope> | null;
} = { userId: '', role: 'operations_officer', grants: null };
const as = (
  userId: string,
  role: RoleKey,
  grants: ReadonlyMap<Permission, AccessScope> | null = null,
) => {
  current.userId = userId;
  current.role = role;
  current.grants = grants;
};

const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeA,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.role],
  departmentId: null,
  level: 'staff',
  status: 'active',
  grants: current.grants ?? grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
};
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 8 });
  rlsPool = new Pool({ connectionString: testDb.appUrl, max: 2 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const staff = async (roleKey: RoleKey) =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId, roleKeys: [roleKey] }))
      .userId;
  U.req = await staff('operations_officer');
  U.other = await staff('operations_officer');
  U.head = await staff('operations_officer');
  U.mgmt = await staff('management');
  U.proc = await staff('procurement');
  U.admin = await staff('founder');
  roles.management = [U.mgmt];
  roles.founder = [U.admin];
  center = (await createCostCenter(appPool, scopeA)).costCenterId;
  dept = (await createDepartment(appPool, scopeA)).departmentId;
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(sql`UPDATE app.departments SET head_user_id = ${U.head} WHERE id = ${dept}`),
  );

  const audit = new AuditService(db);
  as(U.admin, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const adminPublisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  for (const [key, name, spec] of [
    [PURCHASE_REQUEST_DOCUMENT_TYPE, 'Purchase request', PURCHASE_REQUEST_WORKFLOW_SPEC],
    [EMERGENCY_REVIEW_DOCUMENT_TYPE, 'Emergency purchase review', EMERGENCY_REVIEW_WORKFLOW_SPEC],
  ] as const) {
    await admin.createWorkflow({ key, name, spec });
    await adminPublisher.publish(key, 1, SKIP_LIVE_PUBLISHER_CHECK);
  }

  const approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  approvals.registerSubject(new PurchaseRequestSubject(() => now));
  requests = new PurchaseRequestsService(
    db,
    authz as unknown as AuthzService,
    approvals,
    notify,
    audit,
    new NumberingService(),
    new MoneyService(db, {} as never),
    caller,
    () => now,
  );

  root = await mkdtemp(join(tmpdir(), 'bos-pr-attachments-'));
  docs = new DocumentsService(
    db,
    new DiskStorageAdapter(root),
    new SignedLinks('pr-attachments-test-signing-key-0000000000', {
      claim: () => Promise.resolve(true),
    }),
    { add: vi.fn().mockResolvedValue({}) } as unknown as Queue,
    authz,
    audit,
  );
  docs.registerOwner(new PurchaseRequestOwnerPolicy(drizzlePurchaseRequestHeadLoader(db)));
  service = new PurchaseRequestAttachmentsService(
    db,
    authz as unknown as AuthzService,
    audit,
    docs,
    caller,
  );
});

afterAll(async () => {
  await appPool?.end();
  await rlsPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  as(U.req, 'operations_officer');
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

const body = (over: Partial<CreatePurchaseRequestBody> = {}): CreatePurchaseRequestBody => ({
  requestType: 'goods',
  departmentId: dept,
  costCenterId: center,
  justification: 'Chairs for the new training room',
  requiredBy: '2026-12-01',
  budgetCode: 'OPS-2083',
  currency: 'NPR',
  isEmergency: false,
  lines: [{ description: 'Chairs', uom: 'pcs', quantity: '10', estimatedUnitPrice: '4500.00' }],
  ...over,
});
const draft = async (over: Partial<CreatePurchaseRequestBody> = {}) =>
  (await requests.create(body(over), randomUUID())).id;
const emergencyDraft = () => draft({ isEmergency: true, emergencyReason: 'Pump failed' });

/** A document of `ownerType` for `ownerId` with one version in scan status `status`, as an upload leaves it. */
async function uploadedDoc(
  ownerId: string,
  status: DocumentVersionStatus = 'clean',
  ownerType: string = PURCHASE_REQUEST_OWNER_TYPE,
): Promise<string> {
  return withTx(db, scopeA, systemActor('test'), async (tx) => {
    const { rows } = await tx.execute(
      sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${ownerType}, ${ownerId}) RETURNING id`,
    );
    const documentId = (rows[0] as { id: string }).id;
    await tx.execute(
      sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
            declared_mime, size_bytes, storage_key, status)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${documentId}, 1, 'quote.pdf',
                  'application/pdf', 1024, ${`${scopeA.tenantId}/${randomUUID()}`}, ${status})`,
    );
    return documentId;
  });
}

const link = (
  prId: string,
  documentId: string,
  kind: 'specification' | 'emergency_evidence' | 'other' = 'other',
  shareWithVendors = false,
) => service.link(prId, { documentId, kind, shareWithVendors }, randomUUID());

const rowsOf = (prId: string) =>
  withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) =>
      await tx
        .select()
        .from(purchaseRequestAttachments)
        .where(eq(purchaseRequestAttachments.purchaseRequestId, prId)),
  );

async function auditOf(prId: string, action: string) {
  const { rows } = await ownerPool.query<{ before: unknown; after: unknown }>(
    'SELECT before, after FROM audit.audit_events WHERE entity_id = $1 AND action = $2',
    [prId, action],
  );
  return rows;
}

// ------------------------------------------------------------------------------------------------ tests

describe('linking a file', () => {
  it('the requester links an uploaded file to a draft and lists it', async () => {
    const prId = await draft();
    const documentId = await uploadedDoc(prId);
    const view = await link(prId, documentId, 'other', true);
    expect(view).toMatchObject({
      documentId,
      versionId: expect.any(String) as unknown,
      filename: 'quote.pdf',
      mimeType: 'application/pdf',
      kind: 'other',
      shareWithVendors: true,
      scanStatus: 'clean',
      addedByName: expect.any(String) as unknown,
    });
    expect(await service.list(prId)).toEqual([view]);
    expect(await auditOf(prId, 'procurement.pr.file_added')).toEqual([
      {
        before: null,
        after: { attachmentId: view.id, documentId, kind: 'other', shareWithVendors: true },
      },
    ]);
  });

  it('refuses a document of another owner or another request', async () => {
    const prId = await draft();
    const otherPr = await draft();
    for (const documentId of [
      await uploadedDoc(prId, 'clean', 'vendor_bill_intake'),
      await uploadedDoc(otherPr),
    ]) {
      const error = await httpErrorOf(link(prId, documentId));
      expect(error.getStatus()).toBe(400);
      expect(error.getResponse()).toMatchObject({
        code: 'bad_request',
        message: 'That file was not uploaded to this request.',
      });
    }
    expect(await rowsOf(prId)).toEqual([]);
  });

  it('refuses an infected file', async () => {
    const prId = await draft();
    const error = await httpErrorOf(link(prId, await uploadedDoc(prId, 'infected')));
    expect(error.getStatus()).toBe(409);
    expect(codeOf(error)).toBe('document_infected');
    expect(await rowsOf(prId)).toEqual([]);
  });

  it('refuses emergency evidence on a normal request, and shared emergency evidence', async () => {
    const normal = await draft();
    const e1 = await httpErrorOf(link(normal, await uploadedDoc(normal), 'emergency_evidence'));
    expect(e1.getStatus()).toBe(400);
    expect(e1.getResponse()).toMatchObject({
      code: 'bad_request',
      message: 'Only an emergency request takes emergency evidence.',
    });

    const emergency = await emergencyDraft();
    const e2 = await httpErrorOf(
      link(emergency, await uploadedDoc(emergency), 'emergency_evidence', true),
    );
    expect(e2.getStatus()).toBe(400);
    expect(e2.getResponse()).toMatchObject({
      code: 'bad_request',
      message: 'A file marked Emergency evidence cannot be shared with vendors.',
    });
  });

  it('the same file twice is a conflict', async () => {
    const prId = await draft();
    const documentId = await uploadedDoc(prId);
    await link(prId, documentId);
    const error = await httpErrorOf(link(prId, documentId, 'specification'));
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'conflict',
      message: 'This file is already attached.',
    });
  });
});

describe('after submit', () => {
  it('a submitted request refuses add, change and remove', async () => {
    const prId = await draft();
    const documentId = await uploadedDoc(prId);
    const view = await link(prId, documentId);
    await requests.submit(prId, undefined, randomUUID());

    const refusals = [
      await httpErrorOf(link(prId, await uploadedDoc(prId))),
      await httpErrorOf(service.update(prId, view.id, { shareWithVendors: true }, randomUUID())),
      await httpErrorOf(service.remove(prId, view.id, randomUUID())),
    ];
    for (const error of refusals) {
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toMatchObject({
        code: 'invalid_transition',
        message: 'Files can be changed only while the request is a draft or returned.',
      });
    }
  });

  it('a returned request takes files again', async () => {
    const prId = await draft();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.purchase_requests SET status = 'returned' WHERE id = ${prId}`),
    );
    const view = await link(prId, await uploadedDoc(prId));
    expect(view.kind).toBe('other');
  });
});

describe('changing and removing', () => {
  it('marks a file as emergency evidence and back', async () => {
    const prId = await emergencyDraft();
    const view = await link(prId, await uploadedDoc(prId));
    const marked = await service.update(
      prId,
      view.id,
      { kind: 'emergency_evidence' },
      randomUUID(),
    );
    expect(marked).toMatchObject({
      id: view.id,
      kind: 'emergency_evidence',
      shareWithVendors: false,
    });
    expect((await service.list(prId))[0]?.kind).toBe('emergency_evidence');
    const back = await service.update(prId, view.id, { kind: 'other' }, randomUUID());
    expect(back.kind).toBe('other');
  });

  it('removes the link and the document, audited', async () => {
    const prId = await draft();
    const documentId = await uploadedDoc(prId);
    const view = await link(prId, documentId, 'specification');
    await service.remove(prId, view.id, randomUUID());

    expect(await service.list(prId)).toEqual([]);
    const [doc] = await withTx(
      db,
      scopeA,
      systemActor('test'),
      async (tx) =>
        await tx
          .select({ removedAt: documents.removedAt })
          .from(documents)
          .where(eq(documents.id, documentId)),
    );
    expect(doc?.removedAt).toBeInstanceOf(Date);
    expect(await auditOf(prId, 'procurement.pr.file_removed')).toEqual([
      {
        before: {
          attachmentId: view.id,
          documentId,
          kind: 'specification',
          shareWithVendors: false,
        },
        after: null,
      },
    ]);
  });

  it('removing a file not yet scanned deletes its quarantined bytes after the commit', async () => {
    const prId = await draft();
    const documentId = await uploadedDoc(prId, 'quarantined');
    const view = await link(prId, documentId);
    const cleanup = vi.spyOn(docs, 'cleanupRemoved');
    await service.remove(prId, view.id, randomUUID());
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.calls[0]?.[0].map((v) => [v.documentId, v.status])).toEqual([
      [documentId, 'quarantined'],
    ]);
    cleanup.mockRestore();
  });

  it('an emergency draft edited into a normal one keeps its files, unmarked as evidence', async () => {
    const prId = await emergencyDraft();
    const documentId = await uploadedDoc(prId);
    await link(prId, documentId, 'emergency_evidence');
    await requests.update(prId, body({ isEmergency: false }), undefined, randomUUID());
    expect((await service.list(prId)).map((f) => [f.documentId, f.kind])).toEqual([
      [documentId, 'other'],
    ]);
  });

  it('the generic document route cannot remove a linked file behind the request', async () => {
    const prId = await draft();
    const documentId = await uploadedDoc(prId);
    await link(prId, documentId);
    const refused = await httpErrorOf(docs.remove(documentId, { who: caller.current() }));
    expect(refused.getStatus()).toBe(409);
    expect(codeOf(refused)).toBe('conflict');
    expect((await service.list(prId)).map((f) => f.documentId)).toEqual([documentId]);
  });
});

describe('who may', () => {
  it('another requester gets 404', async () => {
    const prId = await draft();
    const view = await link(prId, await uploadedDoc(prId));
    as(U.other, 'operations_officer');
    for (const call of [
      () => service.list(prId),
      () => link(prId, randomUUID()),
      () => service.remove(prId, view.id, randomUUID()),
    ]) {
      const error = await httpErrorOf(call());
      expect(error.getStatus()).toBe(404);
      expect(codeOf(error)).toBe('not_found');
    }
  });

  it('a procurement reader lists the files, cannot change them', async () => {
    const prId = await draft();
    const view = await link(prId, await uploadedDoc(prId));
    as(U.proc, 'procurement');
    expect(await service.list(prId)).toEqual([view]);
    // Procurement holds procurement.pr.create at `own` only (prRequesterGrants), so another requester's request is
    // out of its create scope: refused as not found, never confirmed with a 403.
    const error = await httpErrorOf(link(prId, await uploadedDoc(prId)));
    expect(error.getStatus()).toBe(404);
    expect(codeOf(error)).toBe('not_found');
  });

  it('the approver sees the files in the approval context, clean ones only', async () => {
    const prId = await emergencyDraft();
    const clean = await link(prId, await uploadedDoc(prId), 'emergency_evidence');
    await link(prId, await uploadedDoc(prId, 'quarantined'), 'emergency_evidence');
    await requests.submit(prId, undefined, randomUUID());

    const head: Principal = {
      ...principalNow(),
      userId: U.head,
      zitadelUserId: `z-${U.head}`,
      departmentId: dept,
      level: 'head',
      grants: new Map<Permission, AccessScope>([['procurement.pr.read', 'department']]),
    };
    // ApprovalsService.contextOf passes its bare pool; X-T03's wrapped pool scopes each statement to the tenant.
    const scopedDb = drizzle({ client: tenantScopedPool(rlsPool) });
    const context = await runWithTenantScope(scopeA.tenantId, () =>
      new PurchaseRequestSubject().context(scopedDb, scopeA, { documentId: prId }, head),
    );
    expect(context?.documents.map((d) => d.documentId)).toEqual([clean.documentId]);
  });

  it('R-54 the approval request behind the panel is read under RLS for its tenant and not for another', async () => {
    const prId = await emergencyDraft();
    await link(prId, await uploadedDoc(prId), 'emergency_evidence');
    await requests.submit(prId, undefined, randomUUID());
    // The approval panel reads app.approval_requests (a kernel table, 0312) on the app pool inside a request: X-T03's
    // wrapped pool sets the tenant per statement. The query keeps tenant A's own filter; only the tenant set on the
    // connection changes, so an empty answer comes from the policy, not from the WHERE.
    const scopedDb = drizzle({ client: tenantScopedPool(rlsPool) });
    const requestIdsWithTenantSet = (tenantId: string) =>
      runWithTenantScope(
        tenantId,
        async () =>
          await scopedDb
            .select({ id: approvalRequests.id })
            .from(approvalRequests)
            .where(
              and(
                eq(approvalRequests.tenantId, scopeA.tenantId),
                eq(approvalRequests.documentId, prId),
              ),
            ),
      );
    expect(await requestIdsWithTenantSet(scopeA.tenantId)).toHaveLength(1);
    expect(await requestIdsWithTenantSet(randomUUID())).toEqual([]);
  });
});
