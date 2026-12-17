// Real PostgreSQL, scope checks and audit writes; only caller context is faked.
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/reports-export.integration.test.ts
import { ReportResultSchema } from '@bos/contracts';
import { expect, it } from 'vitest';
import { csvDocument } from './report-csv';
import {
  U,
  as,
  current,
  roleGrants,
  freshEntity,
  seedApproval,
  seedDeal,
  expiringQuotation,
  reports,
  failure,
  ownerPool,
  scopeB,
  ownerB,
} from './test/harness';

it('export without reports.export is refused', async () => {
  const scope = await freshEntity();
  as(U.boss, roleGrants('accountant'), scope);
  expect(await failure(() => reports.exportCsv('pipeline', {}))).toMatchObject({
    status: 403,
    code: 'forbidden',
  });
  expect(await failure(() => reports.exportCsv('lost_deals', {}))).toMatchObject({
    status: 404,
    code: 'report_not_found',
  });
  as(U.s1, new Map([['reports.export', 'all']]), scope);
  expect(await failure(() => reports.exportCsv('pipeline', {}))).toMatchObject({ status: 403 });
  as(U.boss, roleGrants('management'), scope);
  expect(await failure(() => reports.exportCsv('pipeline', { groupBy: 'nope' }))).toMatchObject({
    status: 400,
    code: 'invalid_group_by',
  });
});
it("export follows the caller's reach", async () => {
  const scope = await freshEntity();
  await seedDeal(scope, { owner: U.s1, value: '111.00' });
  await seedDeal(scope, { owner: U.s2, value: '222.00' });
  as(
    U.s1,
    new Map([
      ['reports.commercial.read', 'own'],
      ['reports.export', 'all'],
    ]),
    scope,
  );
  const { csv } = await reports.exportCsv('pipeline', {});
  expect(csv).toContain('111.00');
  expect(csv).not.toContain('222.00');
});
it('export writes one audit event with the filters and row count', async () => {
  const scope = await freshEntity();
  await seedApproval(scope, U.s1, 2);
  as(U.boss, roleGrants('management'), scope);
  await reports.exportCsv('approval_aging', { owner: U.s1 });
  const events = await ownerPool.query(
    "SELECT entity_type,entity_id,meta FROM audit.audit_events WHERE tenant_id=$1 AND organization_id=$2 AND action='report.exported'",
    [scope.tenantId, scope.organizationId],
  );
  expect(events.rows).toEqual([
    {
      entity_type: 'reports',
      entity_id: U.boss,
      meta: { key: 'approval_aging', filters: { owner: U.s1 }, rowCount: 1 },
    },
  ]);
});
it('CSV rows equal the screen rows for the same filters', async () => {
  const scope = await freshEntity();
  await expiringQuotation(scope, 5);
  await expiringQuotation(scope, 12, 'sent', 'USD');
  as(U.boss, roleGrants('management'), scope);
  const filters = { groupBy: 'd14' };
  const r = ReportResultSchema.parse(await reports.get('quotations_expiring', filters));
  const { csv, filename } = await reports.exportCsv('quotations_expiring', filters);
  expect(csv).toBe(
    csvDocument([
      r.columns.map((c) => c.label),
      ...r.rows.map((row) => r.columns.map((c) => String(row[c.key] ?? ''))),
    ]),
  );
  expect(csv.trimEnd().split('\r\n')).toHaveLength(r.rowCount + 1);
  expect(filename).toMatch(/^quotations_expiring-\d{4}-\d{2}-\d{2}\.csv$/);
});
it('a caller of another tenant exports none of tenant A rows for every report key', async () => {
  const scope = await freshEntity();
  await seedDeal(scope, { value: '999.00' });
  await seedApproval(scope, U.s1, 2);
  await expiringQuotation(scope, 5);
  as(U.boss, roleGrants('management'), scope);
  const keys = reports
    .list()
    .filter((r) => r.href === null)
    .map((r) => r.key);
  expect(keys.sort()).toEqual([
    'approval_aging',
    'collections',
    'invoiced_revenue',
    'pipeline',
    'project_status',
    'quotations',
    'quotations_expiring',
  ]);
  const own = new Map<string, { csv: string; rowCount: number }>();
  for (const key of keys) {
    own.set(key, {
      csv: (await reports.exportCsv(key, {})).csv,
      rowCount: (await reports.get(key, {})).rowCount,
    });
  }
  as(ownerB, roleGrants('management'), scopeB);
  for (const key of keys) {
    const result = await reports.get(key, {});
    const exported = await reports.exportCsv(key, {});
    expect(result.rows).toHaveLength(key === 'pipeline' ? 1 : 0);
    expect(exported.csv).not.toContain('999.00');
    const ownExport = own.get(key)!;
    // A report with no tenant-A row exports the header only, so both tenants hold the same bytes.
    if (ownExport.rowCount === 0) expect(exported.csv).toBe(ownExport.csv);
    else expect(exported.csv).not.toBe(ownExport.csv);
  }
  // Returning to the same tenant but another entity also sees no approval/quotation rows.
  const another = await freshEntity();
  as(U.boss, roleGrants('management'), another);
  expect((await reports.get('approval_aging', {})).rows).toEqual([]);
  expect((await reports.get('quotations_expiring', {})).rows).toEqual([]);
  current.grants = roleGrants('management');
});
