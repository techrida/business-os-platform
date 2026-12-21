// 0650_payroll_runs + 0655_payslip_publication + 0660_payslip_payout_links (P7 unit F31, widened by F32).
// D2: the publication checks, the widened status check and the document FK.
// Run with: pnpm --filter @bos/db exec vitest run src/payslip-publication-schema.test.ts
import { randomUUID } from 'node:crypto';

import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { inFixtureTx } from './testing/fixtures.js';
import { createPayrollBase } from './testing/payroll-fixtures.js';
import { createTestDatabase, type TestDatabase } from './testing/test-database.js';

let testDb: TestDatabase;
let owner: Pool;
let app: Pool;

interface Scope {
  tenantId: string;
  organizationId: string;
}

const inTx = inFixtureTx;

beforeAll(async () => {
  testDb = await createTestDatabase();
  owner = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
});

afterAll(async () => {
  await app?.end();
  await owner?.end();
  await testDb?.drop();
});

describe('0650 + 0655 + 0660 and src/schema/payroll-runs.ts', () => {
  it('D2 a published payslip names who and when, an unpublished one why', async () => {
    const base = await createPayrollBase(app, { runStatus: 'locked' });
    const scope: Scope = { tenantId: base.tenantId, organizationId: base.organizationId };
    const other: Scope = { tenantId: base.tenantId, organizationId: randomUUID() };
    await inTx(app, other, (c) =>
      c.query(
        `INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
         VALUES ($1, $2, $1, $3, $3, $3, false)`,
        [other.organizationId, scope.tenantId, `E-${other.organizationId}`],
      ),
    );
    const { userId } = base;
    const ids = { runId: base.runId! };
    const insertPayslip = (extra: {
      status?: string;
      publishedAt?: string | null;
      publishedBy?: string | null;
      unpublishedAt?: string | null;
      unpublishReason?: string | null;
      documentId?: string | null;
    }) =>
      inTx(app, scope, async (c) => {
        const emp = await c.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name)
           VALUES ($1, $2, $3, 'Rich Moneyworth') RETURNING id`,
          [scope.tenantId, scope.organizationId, `E-${randomUUID().slice(0, 8)}`],
        );
        const employeeId = emp.rows[0]!.id;
        return await c.query<{ id: string }>(
          `INSERT INTO app.payslips
             (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status,
              published_at, published_by, unpublished_at, unpublish_reason, document_id)
           VALUES ($1, $2, $3, $4, 100.00, 0.00, 100.00, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            ids.runId,
            employeeId,
            extra.status ?? 'final',
            extra.publishedAt ?? null,
            extra.publishedBy ?? null,
            extra.unpublishedAt ?? null,
            extra.unpublishReason ?? null,
            extra.documentId ?? null,
          ],
        );
      });

    const finalRow = await insertPayslip({});
    expect(typeof finalRow.rows[0]?.id).toBe('string');
    await expect(
      insertPayslip({ status: 'published', publishedAt: null, publishedBy: userId }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payslips_published_check' });
    await expect(
      insertPayslip({
        status: 'published',
        publishedAt: new Date().toISOString(),
        publishedBy: null,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payslips_published_check' });
    const publishedRow = await insertPayslip({
      status: 'published',
      publishedAt: new Date().toISOString(),
      publishedBy: userId,
    });
    expect(typeof publishedRow.rows[0]?.id).toBe('string');
    await expect(
      insertPayslip({
        status: 'unpublished',
        unpublishedAt: new Date().toISOString(),
        unpublishReason: null,
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'payslips_unpublished_check' });
    const unpublishedRow = await insertPayslip({
      status: 'unpublished',
      unpublishedAt: new Date().toISOString(),
      unpublishReason: 'Wrong month',
    });
    expect(typeof unpublishedRow.rows[0]?.id).toBe('string');
    await expect(insertPayslip({ status: 'paid' })).rejects.toMatchObject({
      code: '23514',
      constraint: 'payslips_status_check',
    });

    const foreignDoc = await inTx(app, other, (c) =>
      c.query<{ id: string }>(
        `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
         VALUES ($1, $2, 'payslip', $3) RETURNING id`,
        [other.tenantId, other.organizationId, randomUUID()],
      ),
    );
    await expect(insertPayslip({ documentId: foreignDoc.rows[0]!.id })).rejects.toMatchObject({
      code: '23503',
      constraint: 'payslips_document_fk',
    });
  });
});
