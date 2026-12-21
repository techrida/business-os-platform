// Integration tests of the payslip file route (P7 unit F31, tests F1 to F6) on real Postgres, real documents storage
// on a temporary directory and the real documents service (two instances: API policy mode 'api', worker policy mode
// 'worker'). Faked: request caller, authz guard via real can(), the ID-token verifier, the PDF renderer, queue.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/payslips/my-payslips.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type Permission, type Scope } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { inFixtureTx } from '@bos/db/testing';
import { NotFoundException, type INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../../app.setup';
import { AuditService } from '../../../platform/audit/audit.service';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../platform/config/config';
import { JwtVerifier } from '../../../platform/auth/jwt-verifier';
import { STEP_UP_MAX_AGE_SECONDS } from '../../../platform/auth/step-up';
import { DB, type Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import { grantsOf } from '../../../testing/test/principal';
import { createRouteGrantGuard } from '../../../testing/test/route-grant-guard';
import type { ApprovalsService } from '../../approvals/requests.service';
import type { LedgerService } from '../../ledger/ledger.service';
import type { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import type { PayrollCalculator } from '../runs/payroll-calculator';
import { PayrollRunsCaller } from '../runs/payroll-runs.caller';
import { PayrollRunsService } from '../runs/payroll-runs.service';
import { MyPayslipsController } from './my-payslips.controller';
import { PayslipRenderNudge } from './payslip-render.nudge';
import { PayslipRenderSweeper } from './payslip-render.sweeper';
import { PayslipsCaller, PayslipsService } from './payslips.service';
import {
  createPayslipCallerState,
  createPayslipDocumentsService,
  createPayslipsDbHarness,
  PAYSLIP_TEST_PDF as PDF,
  payslipErrorOf as errorOf,
  seedPayslipCompany,
  type PayslipCompanyFixture,
  type PayslipTestUser as User,
} from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });

const FRESH = 'fresh.token.value';
const STALE = 'stale.token.value';
const OTHER = 'other.token.value';

type Fixture = PayslipCompanyFixture & {
  payslips: PayslipCompanyFixture['payslips'] & { otherRun: string };
  documentId: string;
  versionId: string;
};

let dbHarness: Awaited<ReturnType<typeof createPayslipsDbHarness>>;
let ownerPool: Awaited<ReturnType<typeof createPayslipsDbHarness>>['ownerPool'];
let appPool: Awaited<ReturnType<typeof createPayslipsDbHarness>>['appPool'];
let db: Db;
let app: INestApplication;
let baseUrl: string;
let storageRoot: string;
let apiDocs: DocumentsService;
let workerDocs: DocumentsService;
let sweeper: PayslipRenderSweeper;
let payslips: PayslipsService;
let runs: PayrollRunsService;
let f: Fixture;
const emails = new Map<string, string>();
const { current, principalNow, caller, as } = createPayslipCallerState();
const RouteGrantGuard = createRouteGrantGuard(principalNow, { allowAnyAuthenticated: true });
const inTx = inFixtureTx;

async function seedCompany(): Promise<Fixture> {
  const seeded = await seedPayslipCompany(appPool, ownerPool, emails, {
    books: 'live',
    withOtherRun: true,
  });
  return {
    ...seeded,
    payslips: { ...seeded.payslips, otherRun: seeded.payslips.otherRun! },
    documentId: '',
    versionId: '',
  };
}

const signed = (user: User, path: string, token?: string) => {
  as(user);
  const req = request(baseUrl).get(path);
  return token === undefined ? req : req.set('x-bos-id-token', token);
};

beforeAll(async () => {
  dbHarness = await createPayslipsDbHarness();
  ownerPool = dbHarness.ownerPool;
  appPool = dbHarness.appPool;
  db = dbHarness.db;
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-my-payslips-'));
  const audit = new AuditService(db);
  const queue = {
    add: vi.fn().mockResolvedValue({ id: 'job' }),
    addBulk: vi.fn().mockResolvedValue([]),
    getJob: vi.fn().mockResolvedValue(undefined),
  };
  apiDocs = createPayslipDocumentsService(db, storageRoot, 'api', queue as never);
  workerDocs = createPayslipDocumentsService(db, storageRoot, 'worker', queue as never);
  const tenants = new TenantRunner(db, dbHarness.ownerDb);
  sweeper = new PayslipRenderSweeper(tenants, workerDocs, {
    htmlToPdf: () => Promise.resolve(PDF),
  });
  const directory = {
    emailOf: (userId: string) => Promise.resolve(emails.get(userId) ?? null),
  } as unknown as UserDirectory;
  const notify = new NotifyService(
    db,
    { WORKSPACE_PUBLIC_URL: 'https://app.example.com' } as CoreConfig,
    directory,
    queue as never,
  );
  const fakeRunsCaller = new PayrollRunsCaller();
  fakeRunsCaller.current = () => caller.current();
  runs = new PayrollRunsService(
    db,
    fakeRunsCaller,
    audit,
    {} as ApprovalsService,
    {} as LedgerService,
    {} as PayrollInputsPort,
    {} as PayrollCalculator,
    queue as never,
  );
  const fakeCaller = new PayslipsCaller();
  fakeCaller.current = () => caller.current();
  payslips = new PayslipsService(
    db,
    fakeCaller,
    runs,
    audit,
    notify,
    new EventsService(),
    apiDocs,
    new PayslipRenderNudge(queue as never),
  );
  const fakeVerifier = {
    verifyIdToken: (raw: string) => {
      if (raw === FRESH) {
        return Promise.resolve({ auth_time: Math.floor(Date.now() / 1000) - 60 });
      }
      if (raw === STALE) {
        return Promise.resolve({ auth_time: Math.floor(Date.now() / 1000) - 400 });
      }
      return Promise.reject(new Error('bad token'));
    },
  } as unknown as JwtVerifier;
  const moduleRef = await Test.createTestingModule({
    controllers: [MyPayslipsController],
    providers: [
      { provide: DB, useValue: db },
      { provide: PayslipsService, useValue: payslips },
      { provide: JwtVerifier, useValue: fakeVerifier },
      { provide: STEP_UP_MAX_AGE_SECONDS, useValue: 300 },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.use((req: { auth?: unknown }, _res: unknown, next: () => void) => {
    req.auth = { userId: current.user.id };
    next();
  });
  app.useGlobalFilters(new ErrorBodyFilter());
  app.useGlobalGuards(new RouteGrantGuard(app.get(Reflector)));
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await rm(storageRoot, { recursive: true, force: true });
  await dbHarness?.close();
});

beforeEach(async () => {
  f = await seedCompany();
  as(f.users.founder2);
  const res = await payslips.publish(f.runId, { expectedVersion: 3, notify: false }, randomUUID());
  expect(res.publishedCount).toBe(3);
  expect(await sweeper.renderOne(f.scope, f.payslips.a)).toBe('rendered');
  const doc = await ownerPool.query<{ document_id: string }>(
    'SELECT document_id FROM app.payslips WHERE id = $1',
    [f.payslips.a],
  );
  f.documentId = doc.rows[0]!.document_id;
  const version = await ownerPool.query<{ id: string }>(
    `SELECT id FROM app.document_versions WHERE document_id = $1 ORDER BY version DESC LIMIT 1`,
    [f.documentId],
  );
  f.versionId = version.rows[0]!.id;
});

describe('payslip file route (F31)', () => {
  it('F1 the payslip file needs a fresh sign-in under every option of card A-11', async () => {
    const allPayroll = new Map<Permission, Scope>();
    for (const [key, scope] of grantsOf('founder')) {
      if (key.startsWith('payroll.')) allPayroll.set(key, scope);
    }
    const options: { name: string; grants: Map<Permission, Scope> }[] = [
      {
        name: 'a need to know',
        grants: new Map<Permission, Scope>([
          ['payroll.payslip.read', 'own'],
          ['payroll.salary.read', 'all'],
        ]),
      },
      { name: 'b tighter', grants: new Map<Permission, Scope>([['payroll.payslip.read', 'own']]) },
      { name: 'c open', grants: allPayroll },
    ];
    for (const option of options) {
      f.users.empA.grants = option.grants;
      const path = `/v1/me/payslips/${f.payslips.a}/document`;
      const none = await signed(f.users.empA, path);
      expect(none.status, option.name).toBe(401);
      expect(errorOf(none.body).code, option.name).toBe('step_up_required');
      const stale = await signed(f.users.empA, path, STALE);
      expect(stale.status, option.name).toBe(401);
      const other = await signed(f.users.empA, path, OTHER);
      expect(other.status, option.name).toBe(401);
      const fresh = await signed(f.users.empA, path, FRESH);
      expect(fresh.status, option.name).toBe(200);
      expect(fresh.headers['content-type'], option.name).toContain('application/pdf');
      expect(Buffer.from(fresh.body as Buffer).equals(PDF), option.name).toBe(true);
    }
  });

  it('F2 the payslip file is never cached and is audited', async () => {
    as(f.users.empA);
    const res = await request(baseUrl)
      .get(`/v1/me/payslips/${f.payslips.a}/document`)
      .set('x-bos-id-token', FRESH)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(String(res.headers['cache-control'])).toContain('no-store');
    expect(String(res.headers['x-content-type-options'])).toBe('nosniff');
    expect(String(res.headers['content-disposition'])).toMatch(/^attachment/);
    expect(Buffer.from(res.body as Buffer).equals(PDF)).toBe(true);

    const rows = await ownerPool.query<{
      action: string;
      entity_id: string;
      actor_id: string;
      meta: unknown;
    }>(
      `SELECT action, entity_id, actor_id, meta FROM audit.audit_events
        WHERE tenant_id = $1 AND action = 'payroll.payslip.downloaded'`,
      [f.scope.tenantId],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.entity_id).toBe(f.payslips.a);
    expect(rows.rows[0]!.actor_id).toBe(f.users.empA.id);
    const metaText = JSON.stringify(rows.rows[0]!.meta);
    for (const amount of ['50000', '45000']) expect(metaText).not.toContain(amount);
  });

  it("F3 another person's payslip file is a 404", async () => {
    const pathA = `/v1/me/payslips/${f.payslips.a}/document`;
    const cAsksA = await signed(f.users.empC, pathA, FRESH);
    expect(cAsksA.status).toBe(404);
    expect(errorOf(cAsksA.body).code).toBe('not_found');

    const founderAsksA = await signed(f.users.founder1, pathA, FRESH);
    expect(founderAsksA.status).toBe(404);

    const otherTenant = await createTenantWithEntity(appPool);
    const { userId: otherFounderId } = await createStaffUser(appPool, {
      tenantId: otherTenant.tenantId,
      organizationId: otherTenant.organizationId,
      idpOrgId: otherTenant.idpOrgId,
      roleKeys: ['founder'],
    });
    const otherFounder: User = {
      id: otherFounderId,
      role: 'founder',
      scope: { tenantId: otherTenant.tenantId, organizationId: otherTenant.organizationId },
      grants: grantsOf('founder'),
    };
    const wrongTenant = await signed(otherFounder, pathA, FRESH);
    expect(wrongTenant.status).toBe(404);

    const aAsksB = await signed(f.users.empA, `/v1/me/payslips/${f.payslips.b}/document`, FRESH);
    expect(aAsksB.status).toBe(404);

    const aAsksFinal = await signed(
      f.users.empA,
      `/v1/me/payslips/${f.payslips.otherRun}/document`,
      FRESH,
    );
    expect(aAsksFinal.status).toBe(404);

    const aAsksRandom = await signed(
      f.users.empA,
      `/v1/me/payslips/${randomUUID()}/document`,
      FRESH,
    );
    expect(aAsksRandom.status).toBe(404);

    const noHeader = await signed(f.users.empC, pathA);
    expect(noHeader.status).toBe(401);
  });

  it('F4 a payslip file being prepared is a 409', async () => {
    const g = await seedCompany();
    as(g.users.founder2);
    await payslips.publish(g.runId, { expectedVersion: 3, notify: false }, randomUUID());
    const path = `/v1/me/payslips/${g.payslips.a}/document`;
    const notRendered = await signed(g.users.empA, path, FRESH);
    expect(notRendered.status).toBe(409);
    expect(errorOf(notRendered.body).code).toBe('payslip_document_pending');

    const docId = await inTx(ownerPool, g.scope, async (c) => {
      const doc = await c.query<{ id: string }>(
        `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id, created_by)
         VALUES ($1, $2, 'payslip', $3, $4) RETURNING id`,
        [g.scope.tenantId, g.scope.organizationId, g.payslips.a, g.users.founder1.id],
      );
      const documentId = doc.rows[0]!.id;
      const versionId = randomUUID();
      await c.query(
        `INSERT INTO app.document_versions
           (id, tenant_id, organization_id, document_id, version, filename, declared_mime,
            size_bytes, storage_key, status)
         VALUES ($1, $2, $3, $4, 1, 'payslip.pdf', 'application/pdf', 100, $5, 'awaiting_content')`,
        [
          versionId,
          g.scope.tenantId,
          g.scope.organizationId,
          documentId,
          `${g.scope.tenantId}/${versionId}`,
        ],
      );
      await c.query('UPDATE app.payslips SET document_id = $1 WHERE id = $2', [
        documentId,
        g.payslips.a,
      ]);
      return documentId;
    });
    expect(docId.length).toBeGreaterThan(0);
    const awaiting = await signed(g.users.empA, path, FRESH);
    expect(awaiting.status).toBe(409);
    expect(errorOf(awaiting.body).code).toBe('payslip_document_pending');
  });

  it('F5 generic document routes never serve a payslip file', async () => {
    as(f.users.founder1);
    const workerGet = vi.spyOn(workerDocs, 'get');
    const workerLink = vi.spyOn(workerDocs, 'issueLink');
    await expect(apiDocs.get(f.scope, f.documentId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(apiDocs.issueLink(f.scope, f.versionId, f.documentId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(workerGet).not.toHaveBeenCalled();
    expect(workerLink).not.toHaveBeenCalled();
  });

  it('F6 my payslip routes need the key', async () => {
    as(f.users.clerk1);
    const list = await request(baseUrl).get('/v1/me/payslips');
    expect(list.status).toBe(403);
    const doc = await request(baseUrl).get(`/v1/me/payslips/${f.payslips.a}/document`);
    expect(doc.status).toBe(403);
  });
});
