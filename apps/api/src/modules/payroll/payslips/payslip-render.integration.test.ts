// Integration tests of the payslip render sweeper (P7 unit F31, R1 to R3) on real Postgres and real storage on a
// temporary directory. Real: migrations, TenantRunner, DocumentsService with the worker owner policy, the disk
// storage adapter. Faked: the PDF renderer (answers fixed bytes) and the audit/scan-queue ports of documents.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/payslips/payslip-render.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import type { TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import { drizzlePayslipHeadLoader, PayslipDocumentOwnerPolicy } from './payslip-owner.policy';
import { PAYSLIP_RENDER_PDF, PayslipRenderSweeper } from './payslip-render.sweeper';
import { PAYSLIP_OWNER_TYPE } from './payslips.constants';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n'),
  Buffer.alloc(200, 0x20),
]);

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let storageRoot: string;
let workerDocs: DocumentsService;
let sweeper: PayslipRenderSweeper;
const htmlSeen: string[] = [];
let failOnce = false;

const renderer = {
  htmlToPdf: vi.fn((html: string) => {
    htmlSeen.push(html);
    if (failOnce) {
      failOnce = false;
      return Promise.reject(new Error('renderer down'));
    }
    return Promise.resolve(PDF);
  }),
};

interface Fixture {
  scope: TxScope;
  runId: string;
  payslips: { a: string; b: string; c: string };
  users: { founder1: string; founder2: string; finance1: string; empA: string; empC: string };
}

async function seedCompanyL(monthName = 'Shrawan 2082'): Promise<Fixture> {
  const tenant = await createTenantWithEntity(appPool);
  const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const info = { tenantId: tenant.tenantId, organizationId: scope.organizationId };
  const staff = async () =>
    (
      await createStaffUser(appPool, {
        tenantId: info.tenantId,
        organizationId: info.organizationId,
        idpOrgId: tenant.idpOrgId,
      })
    ).userId;
  const founder1 = await staff();
  const founder2 = await staff();
  const finance1 = await staff();
  const empA = await staff();
  const empC = await staff();

  const client = await ownerPool.connect();
  let ids: { runId: string; a: string; b: string; c: string };
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', 'system:payslip-render-test'],
      ['bos.correlation_id', `payslip-render-test:${randomUUID()}`],
      ['bos.tenant_id', scope.tenantId],
      ['bos.organization_id', scope.organizationId],
    ] as const) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const q = async <T extends Record<string, unknown>>(text: string, values: unknown[]) =>
      (await client.query<T>(text, values)).rows[0]!;
    const doc = await q<{ id: string }>(
      `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id, created_by)
       VALUES ($1, $2, 'adviser_signoff', $3, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, randomUUID(), founder1],
    );
    const signoff = await q<{ id: string }>(
      `INSERT INTO app.adviser_signoffs
         (tenant_id, organization_id, area, adviser_name, signed_on, document_id, recorded_by)
       VALUES ($1, $2, 'payroll', 'Test Adviser', '2026-07-01', $3, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, doc.id, founder1],
    );
    await client.query(
      `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by, books_start_date)
       VALUES ($1, $2, 'live', now(), $3, '2026-07-17')`,
      [scope.tenantId, scope.organizationId, founder1],
    );
    const fy = await q<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const fp = await q<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, 1, 2083, 1, $4, '2026-07-17', '2026-08-16') RETURNING id`,
      [scope.tenantId, scope.organizationId, fy.id, monthName],
    );
    const ap = await q<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, '2026-07-17', '2026-08-16', 2083, 1, 'locked', now(), $3) RETURNING id`,
      [scope.tenantId, scope.organizationId, finance1],
    );
    const reg = await q<{ id: string }>(
      `INSERT INTO app.payroll_input_registers
         (tenant_id, organization_id, period_id, status, locked_at, locked_by, source_digest, built_by)
       VALUES ($1, $2, $3, 'locked', now(), $4, 'digest', $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, ap.id, finance1],
    );
    const run = await q<{ id: string }>(
      `INSERT INTO app.payroll_runs
         (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
          input_register_id, input_register_version, status, prepared_by, locked_at, version)
       VALUES ($1, $2, $3, 1, 'regular', false, $4, 1, 'locked', $5, now(), 3) RETURNING id`,
      [scope.tenantId, scope.organizationId, fp.id, reg.id, finance1],
    );
    const component = async (code: string, kind: string, sort: number) => {
      const comp = await q<{ id: string }>(
        `INSERT INTO app.payroll_components (tenant_id, organization_id, code, name, kind, calc, sort)
         VALUES ($1, $2, $3, $3, $4, 'fixed', $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, code, kind, sort],
      );
      const version = await q<{ id: string }>(
        `INSERT INTO app.payroll_component_versions
           (tenant_id, organization_id, component_id, effective_from, is_example, signoff_id, created_by)
         VALUES ($1, $2, $3, '2026-01-01', false, $4, $5) RETURNING id`,
        [scope.tenantId, scope.organizationId, comp.id, signoff.id, founder1],
      );
      return { compId: comp.id, versionId: version.id };
    };
    const basic = await component('BASIC', 'earning', 10);
    const tax = await component('TAX', 'deduction', 20);
    await component('SSF_ER', 'employer_contribution', 30);
    const employee = async (no: string, name: string, userId: string | null) =>
      (
        await q<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status, user_id, created_by)
           VALUES ($1, $2, $3, $4, 'active', $5, $6) RETURNING id`,
          [scope.tenantId, scope.organizationId, no, name, userId, founder1],
        )
      ).id;
    const empIds = {
      a: await employee('E-001', 'Alpha Rao', empA),
      b: await employee('E-002', 'Beta Shah', null),
      c: await employee('E-003', 'Gamma Lama', empC),
    };
    const payslip = async (
      employeeId: string,
      gross: string,
      deductions: string,
      net: string,
      status: 'final' | 'published',
    ) => {
      const p = await q<{ id: string }>(
        `INSERT INTO app.payslips
           (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status,
            published_at, published_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          run.id,
          employeeId,
          gross,
          deductions,
          net,
          status,
          status === 'published' ? new Date().toISOString() : null,
          status === 'published' ? founder2 : null,
        ],
      );
      const basicAmount = gross;
      const taxAmount = deductions;
      await client.query(
        `INSERT INTO app.payslip_lines
           (tenant_id, organization_id, payslip_id, component_id, component_version_id, inputs, amount)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6), ($1, $2, $3, $7, $8, '{}'::jsonb, $9)`,
        [
          scope.tenantId,
          scope.organizationId,
          p.id,
          basic.compId,
          basic.versionId,
          basicAmount,
          tax.compId,
          tax.versionId,
          taxAmount,
        ],
      );
      return p.id;
    };
    const a = await payslip(empIds.a, '50000.00', '5000.00', '45000.00', 'published');
    const b = await payslip(empIds.b, '40000.00', '4000.00', '36000.00', 'final');
    const c = await payslip(empIds.c, '30000.00', '3000.00', '27000.00', 'published');
    await client.query('COMMIT');
    ids = { runId: run.id, a, b, c };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return {
    scope,
    runId: ids.runId,
    payslips: { a: ids.a, b: ids.b, c: ids.c },
    users: { founder1, founder2, finance1, empA, empC },
  };
}

async function payslipRow(id: string): Promise<{ document_id: string | null; status: string }> {
  const { rows } = await ownerPool.query<{ document_id: string | null; status: string }>(
    'SELECT document_id, status FROM app.payslips WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

async function interviewPayslipDocs(
  scope: TxScope,
  ownerId: string,
): Promise<{ documentId: string; status: string; createdAt: Date }[]> {
  const { rows } = await ownerPool.query<{
    document_id: string;
    version_status: string;
    document_created_at: Date;
  }>(
    `SELECT d.id AS document_id, v.status AS version_status, d.created_at AS document_created_at
       FROM app.documents d
       JOIN app.document_versions v ON v.document_id = d.id AND v.tenant_id = d.tenant_id
      WHERE d.tenant_id = $1 AND d.organization_id = $2 AND d.owner_type = $3 AND d.owner_id = $4
      ORDER BY d.created_at, v.version`,
    [scope.tenantId, scope.organizationId, PAYSLIP_OWNER_TYPE, ownerId],
  );
  return rows.map((row) => ({
    documentId: row.document_id,
    status: row.version_status,
    createdAt: row.document_created_at,
  }));
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 4 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-payslip-render-'));
  const storage = new DiskStorageAdapter(storageRoot);
  workerDocs = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, new MemoryStore(), () => Date.now()),
    { add: vi.fn() } as unknown as Queue,
    { assert: vi.fn() },
    { record: vi.fn().mockResolvedValue(undefined) },
  );
  workerDocs.registerOwner(new PayslipDocumentOwnerPolicy(drizzlePayslipHeadLoader(db), 'worker'));
  const tenants = new TenantRunner(db, drizzle({ client: ownerPool }));
  sweeper = new PayslipRenderSweeper(tenants, workerDocs, renderer);
  void PAYSLIP_RENDER_PDF;
});

afterAll(async () => {
  await rm(storageRoot, { recursive: true, force: true });
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('payslip render sweeper (F31)', () => {
  it('R1 each published payslip is rendered once as a clean PDF owned by the payslip', async () => {
    const f = await seedCompanyL();
    htmlSeen.length = 0;
    renderer.htmlToPdf.mockClear();

    const result = await sweeper.sweep();
    expect(result.failed).toEqual([]);

    const aDocs = await interviewPayslipDocs(f.scope, f.payslips.a);
    const cDocs = await interviewPayslipDocs(f.scope, f.payslips.c);
    const bDocs = await interviewPayslipDocs(f.scope, f.payslips.b);
    expect(aDocs).toHaveLength(1);
    expect(aDocs[0]!.status).toBe('clean');
    expect(cDocs).toHaveLength(1);
    expect(cDocs[0]!.status).toBe('clean');
    expect(bDocs).toHaveLength(0);
    expect((await payslipRow(f.payslips.a)).document_id).toBe(aDocs[0]!.documentId);
    expect((await payslipRow(f.payslips.c)).document_id).toBe(cDocs[0]!.documentId);
    expect((await payslipRow(f.payslips.b)).document_id).toBeNull();

    const callsAfterFirst = renderer.htmlToPdf.mock.calls.length;
    const aHtml = htmlSeen.find((html) => html.includes('Alpha Rao')) ?? '';
    expect(aHtml).toContain('45,000.00');

    await sweeper.sweep();
    expect(renderer.htmlToPdf.mock.calls.length).toBe(callsAfterFirst);
    expect(await interviewPayslipDocs(f.scope, f.payslips.a)).toHaveLength(1);

    expect(await sweeper.renderOne(f.scope, f.payslips.a)).toBe('skipped');
  });

  it('R2 a failed render is tried again', async () => {
    const f = await seedCompanyL('Bhadra 2082');
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    failOnce = true;
    try {
      expect(await sweeper.renderOne(f.scope, f.payslips.a)).toBe('failed');
      expect((await payslipRow(f.payslips.a)).document_id).toBeNull();
      const lines = warn.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
      expect(lines).toContain(f.payslips.a);
      expect(lines).not.toContain('45000');
      expect(lines).not.toContain('45,000');
    } finally {
      warn.mockRestore();
    }

    await sweeper.sweep();
    const docs = await interviewPayslipDocs(f.scope, f.payslips.a);
    expect(docs).toHaveLength(1);
    expect(docs[0]!.status).toBe('clean');
    expect((await payslipRow(f.payslips.a)).document_id).toBe(docs[0]!.documentId);
  });

  it('R3 a stuck payslip file is replaced after ten minutes', async () => {
    const f = await seedCompanyL('Ashwin 2082');
    const insertAwaitingDoc = async (payslipId: string, ageMinutes: number): Promise<string> => {
      const client = await ownerPool.connect();
      try {
        await client.query('BEGIN');
        for (const [key, value] of [
          ['bos.actor_kind', 'system'],
          ['bos.actor_id', 'system:payslip-render-seed'],
          ['bos.correlation_id', `payslip-render-seed:${randomUUID()}`],
          ['bos.tenant_id', f.scope.tenantId],
          ['bos.organization_id', f.scope.organizationId],
        ] as const) {
          await client.query('SELECT set_config($1, $2, true)', [key, value]);
        }
        const doc = await client.query<{ id: string }>(
          `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id, created_at)
           VALUES ($1, $2, 'payslip', $3, now() - ($4::int * interval '1 minute')) RETURNING id`,
          [f.scope.tenantId, f.scope.organizationId, payslipId, ageMinutes],
        );
        const documentId = doc.rows[0]!.id;
        const versionId = randomUUID();
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime,
              size_bytes, storage_key, status)
           VALUES ($1, $2, $3, $4, 1, 'payslip.pdf', 'application/pdf', 100, $5, 'awaiting_content')`,
          [
            versionId,
            f.scope.tenantId,
            f.scope.organizationId,
            documentId,
            `${f.scope.tenantId}/${versionId}`,
          ],
        );
        await client.query('UPDATE app.payslips SET document_id = $1 WHERE id = $2', [
          documentId,
          payslipId,
        ]);
        await client.query('COMMIT');
        return documentId;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    };
    const oldA = await insertAwaitingDoc(f.payslips.a, 11);
    const oldC = await insertAwaitingDoc(f.payslips.c, 1);

    await sweeper.sweep();

    const aDocs = await interviewPayslipDocs(f.scope, f.payslips.a);
    const newA = aDocs.find((doc) => doc.documentId !== oldA);
    expect(newA).toBeDefined();
    expect(newA!.status).toBe('clean');
    expect((await payslipRow(f.payslips.a)).document_id).toBe(newA!.documentId);
    expect((await payslipRow(f.payslips.c)).document_id).toBe(oldC);
  });
});
