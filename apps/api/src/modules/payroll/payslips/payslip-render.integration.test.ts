// Integration tests of the payslip render sweeper (P7 unit F31, R1 to R3) on real Postgres and real storage on a
// temporary directory. Real: migrations, TenantRunner, DocumentsService with the worker owner policy, the disk
// storage adapter. Faked: the PDF renderer (answers fixed bytes) and the audit/scan-queue ports of documents.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/payslips/payslip-render.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import type { TxScope } from '../../../platform/db/tx';
import type { DocumentsService } from '../../../platform/documents/documents.service';
import { PayslipRenderSweeper } from './payslip-render.sweeper';
import { PAYSLIP_OWNER_TYPE } from './payslips.constants';
import {
  createPayslipDocumentsService,
  createPayslipsDbHarness,
  PAYSLIP_TEST_PDF as PDF,
  seedPayslipCompany,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let dbHarness: Awaited<ReturnType<typeof createPayslipsDbHarness>>;
let ownerPool: Awaited<ReturnType<typeof createPayslipsDbHarness>>['ownerPool'];
let appPool: Awaited<ReturnType<typeof createPayslipsDbHarness>>['appPool'];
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
  const seeded = await seedPayslipCompany(appPool, ownerPool, new Map(), {
    books: 'live',
    periodName: monthName,
    publishAC: true,
    withSsfEr: true,
  });
  return {
    scope: seeded.scope,
    runId: seeded.runId,
    payslips: { a: seeded.payslips.a, b: seeded.payslips.b, c: seeded.payslips.c },
    users: {
      founder1: seeded.users.founder1.id,
      founder2: seeded.users.founder2.id,
      finance1: seeded.users.finance1.id,
      empA: seeded.users.empA.id,
      empC: seeded.users.empC.id,
    },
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
  dbHarness = await createPayslipsDbHarness();
  ownerPool = dbHarness.ownerPool;
  appPool = dbHarness.appPool;
  db = dbHarness.db;
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-payslip-render-'));
  workerDocs = createPayslipDocumentsService(db, storageRoot, 'worker');
  const tenants = new TenantRunner(db, dbHarness.ownerDb);
  sweeper = new PayslipRenderSweeper(tenants, workerDocs, renderer);
});

afterAll(async () => {
  await rm(storageRoot, { recursive: true, force: true });
  await dbHarness?.close();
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
