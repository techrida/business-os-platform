// A discarded vendor keeps a real, uploaded KYB file readable on disk (S11 V8).
import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Queue } from 'bullmq';
import type { NextFunction, Request, Response } from 'express';
import { Pool, type PoolClient } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { configureApp } from '../../app.setup';
import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import type { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsController } from '../../platform/documents/documents.controller';
import { DocumentsService } from '../../platform/documents/documents.service';
import { ScannerWarmer } from '../../platform/documents/scanner-warmer';
import { SignedLinks } from '../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../platform/documents/storage.adapter';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { NumberingService } from '../../platform/settings/numbering.service';
import { PartyContactsService } from '../parties/party-contacts.service';
import { PartyReadinessService } from '../parties/party-readiness.service';
import { VerificationController } from '../verification/verification.controller';
import { VerificationService } from '../verification/verification.service';
import { VendorsController } from './vendors.controller';
import { VendorPartyOwnerRegistrar } from './vendors.module';
import { patchVerificationCreateForVendors } from './verification-create.shim';
import { VendorsService } from './vendors.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const SECRET = 's11-vendor-discard-file-test-secret-32-bytes';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let app: INestApplication;
let baseUrl: string;
let storageRoot: string;
let storage: DiskStorageAdapter;
let tenantId: string;
let organizationId: string;
let idpOrgId: string;
let founderId: string;
let procurementId: string;

const current: { userId: string; role: RoleKey } = { userId: '', role: 'founder' };
const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
const scopeNow = () => ({ tenantId, organizationId });
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeNow(),
  orgKind: 'staff',
  partyId: null,
  idpOrgId,
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: scopeNow(),
    actor: { kind: 'user' as const, id: current.userId, correlationId: 's11-v8' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const decision = can(principalNow(), action, ref);
    if (!decision.allowed) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
    }
  },
};

function bindTestCaller(_req: Request, _res: Response, next: NextFunction): void {
  const principal = principalNow();
  runWithRequestStore('s11-v8', () => {
    bindIdentity({
      tenantId,
      organizationId,
      orgKind: 'staff',
      partyId: null,
      idpOrgId,
      userId: principal.zitadelUserId,
      roles: [current.role],
      departmentId: null,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(principal);
    next();
  });
}

async function ownerTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await ownerPool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of Object.entries({
      'bos.tenant_id': tenantId,
      'bos.organization_id': organizationId,
      'bos.actor_kind': 'system',
      'bos.actor_id': 'system:s11-v8',
      'bos.correlation_id': `s11-v8:${randomUUID()}`,
      'bos.ip': '',
      'bos.user_agent': '',
    })) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  tenantId = tenant.tenantId;
  organizationId = tenant.organizationId;
  idpOrgId = tenant.idpOrgId;
  founderId = (await createStaffUser(appPool, { ...scopeNow(), idpOrgId, roleKeys: ['founder'] }))
    .userId;
  procurementId = (
    await createStaffUser(appPool, { ...scopeNow(), idpOrgId, roleKeys: ['procurement'] })
  ).userId;

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-s11-vendor-discard-'));
  storage = new DiskStorageAdapter(storageRoot);
  const docs = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, { claim: () => Promise.resolve(true) }),
    { add: () => Promise.resolve({}) } as unknown as Queue,
    authz,
    { record: () => Promise.resolve(undefined) },
  );
  const audit = new AuditService(db);
  const verification = new VerificationService(
    db,
    docs,
    authz as unknown as AuthzService,
    audit,
    caller,
  );
  new VendorPartyOwnerRegistrar(verification).onModuleInit();
  patchVerificationCreateForVendors(verification, db, caller, authz);
  const vendors = new VendorsService(
    db,
    authz as unknown as AuthzService,
    caller,
    verification,
    audit,
    new PartyContactsService(db, authz as unknown as AuthzService, caller),
    new PartyReadinessService(db, authz as unknown as AuthzService, caller),
    new NumberingService(),
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [VendorsController, VerificationController, DocumentsController],
    providers: [
      { provide: DB, useValue: db },
      { provide: VendorsService, useValue: vendors },
      { provide: VerificationService, useValue: verification },
      { provide: DocumentsService, useValue: docs },
      { provide: ScannerWarmer, useValue: new ScannerWarmer(null) },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.use(bindTestCaller);
  app.useGlobalFilters(new ErrorBodyFilter());
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe('discarding a vendor with an attached KYB file', () => {
  it('keeps the uploaded bytes and document readable after discard', async () => {
    as(procurementId, 'procurement');
    const vendor = await request(baseUrl)
      .post('/v1/vendors')
      .set('Idempotency-Key', randomUUID())
      .send({
        legalName: 'S11 Retention Vendor',
        kind: 'company',
        pan: '987654321',
        vatRegistered: false,
        country: 'NP',
      });
    expect(vendor.status, JSON.stringify(vendor.body)).toBe(201);
    const vendorId = z.object({ id: z.string().uuid() }).parse(vendor.body).id;

    const opened = await request(baseUrl)
      .post('/v1/verification-cases')
      .send({ partyId: vendorId });
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const openedBody = z.object({ id: z.string().uuid(), version: z.number() }).parse(opened.body);
    const caseId = openedBody.id;
    as(founderId, 'founder');
    const created = await request(baseUrl).post('/v1/documents').send({
      ownerType: 'verification_case',
      ownerId: caseId,
      filename: 'tax-clearance.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: PDF.length,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { documentId, versionId } = z
      .object({ documentId: z.string().uuid(), versionId: z.string().uuid() })
      .parse(created.body);
    const uploaded = await request(baseUrl)
      .put(`/v1/documents/${documentId}/versions/${versionId}/content`)
      .set('Content-Type', 'application/pdf')
      .set('Content-Length', String(PDF.length))
      .send(PDF);
    expect(uploaded.status, JSON.stringify(uploaded.body)).toBe(200);

    const versions = await ownerPool.query<{ storage_key: string; sha256: Buffer }>(
      'SELECT storage_key, sha256 FROM app.document_versions WHERE id = $1',
      [versionId],
    );
    const version = versions.rows[0];
    if (version === undefined) throw new Error('uploaded document version missing');
    await storage.promote(version.storage_key);
    const digest = createHash('sha256').update(PDF).digest();
    await ownerTx(async (client) => {
      await client.query(
        `UPDATE app.document_versions SET status = 'clean', sha256 = $2, detected_mime = 'application/pdf', updated_at = now() WHERE id = $1`,
        [versionId, digest],
      );
    });

    const attached = await request(baseUrl)
      .patch(`/v1/verification-cases/${caseId}/checklist`)
      .send({
        key: 'tax_clearance',
        documentId,
        expectedVersion: openedBody.version,
        expiresOn: '2099-01-01',
      });
    expect(attached.status, JSON.stringify(attached.body)).toBe(200);

    const discarded = await request(baseUrl)
      .post(`/v1/vendors/${vendorId}/archive`)
      .set('Idempotency-Key', randomUUID())
      .send({ reason: 'Created in error' });
    expect(discarded.status, JSON.stringify(discarded.body)).toBe(200);
    const doc = await request(baseUrl).get(`/v1/documents/${documentId}`);
    expect(doc.status, JSON.stringify(doc.body)).toBe(200);
    const documentBody = z
      .object({ versions: z.array(z.object({ status: z.string() })) })
      .parse(doc.body);
    expect(documentBody.versions[0]?.status).toBe('clean');

    const retained = await ownerPool.query<{
      removed_at: Date | null;
      storage_key: string;
      sha256: Buffer;
    }>(
      `SELECT d.removed_at, v.storage_key, v.sha256
         FROM app.documents d JOIN app.document_versions v ON v.document_id = d.id
        WHERE d.id = $1 AND v.id = $2`,
      [documentId, versionId],
    );
    expect(retained.rows).toHaveLength(1);
    expect(retained.rows[0]?.removed_at).toBeNull();
    const bytes = await readFile(join(storageRoot, 'clean', version.storage_key));
    expect(createHash('sha256').update(bytes).digest()).toEqual(retained.rows[0]?.sha256);
    expect(bytes).toEqual(PDF);
  });
});
