// Real PostgreSQL views, queries and audited transaction; only caller context is faked.
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/approval-aging.integration.test.ts
import { ReportResultSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';
import {
  U,
  as,
  roleGrants,
  freshEntity,
  seedApproval,
  expiringQuotation,
  reports,
} from './test/harness';

describe('approvals waiting', () => {
  it('the hub lists the two new reports with definitions', async () => {
    const scope = await freshEntity();
    as(U.boss, roleGrants('management'), scope);
    for (const key of ['approval_aging', 'quotations_expiring']) {
      const item = reports.list().find((r) => r.key === key);
      expect(item).toMatchObject({ key, canExport: true, href: null });
      expect(item?.definition).toMatch(/\S/);
    }
  });
  it('approvals are banded by how long the current step waited', async () => {
    const scope = await freshEntity();
    for (const h of [2, 30, 100]) await seedApproval(scope, U.s1, h);
    as(U.boss, roleGrants('management'), scope);
    const r = ReportResultSchema.parse(await reports.get('approval_aging', {}));
    expect(r.series[0]!.points.map((p) => p.y)).toEqual(['1', '1', '1']);
    expect(r.series[0]!.points.map((p) => p.x)).toEqual([
      'Under 24 hours',
      '24 to 72 hours',
      'Over 72 hours',
    ]);
    expect(r.rows.map((row) => row.band)).toEqual([
      'Over 72 hours',
      '24 to 72 hours',
      'Under 24 hours',
    ]);
    expect(r.rows[0]!.amountNpr).toBe('50000.00');
    expect(r.rows[0]!.documentType).toBe('C04 test');
  });
  it('a salesperson sees only requests they submitted', async () => {
    const scope = await freshEntity();
    await seedApproval(scope, U.s1, 2);
    await seedApproval(scope, U.s2, 30);
    for (const reach of ['own', 'department'] as const) {
      as(U.s1, new Map([['reports.commercial.read', reach]]), scope);
      expect((await reports.get('approval_aging', {})).rows).toHaveLength(1);
    }
    as(U.boss, roleGrants('management'), scope);
    expect((await reports.get('approval_aging', {})).rows).toHaveLength(2);
    expect((await reports.get('approval_aging', { owner: U.s1 })).rows).toHaveLength(1);
    expect(
      (await reports.get('approval_aging', { source: 'website', currency: 'USD' })).rows,
    ).toHaveLength(2);
    expect((await reports.get('approval_aging', { from: '2099-01-01' })).rows).toEqual([]);
    expect((await reports.get('approval_aging', { to: '2000-01-01' })).rows).toEqual([]);
  });
});
describe('quotations expiring', () => {
  it('quotations expiring are listed by window and never sum currencies', async () => {
    const scope = await freshEntity();
    await expiringQuotation(scope, 5);
    await expiringQuotation(scope, 12, 'sent', 'USD');
    await expiringQuotation(scope, 25, 'approved');
    await expiringQuotation(scope, 3, 'draft');
    await expiringQuotation(scope, -1);
    as(U.boss, roleGrants('management'), scope);
    for (const [groupBy, n] of [
      ['d7', 1],
      ['d14', 2],
      ['d30', 3],
    ] as const) {
      const r = ReportResultSchema.parse(await reports.get('quotations_expiring', { groupBy }));
      expect(r.rows).toHaveLength(n);
      expect(r.series[0]!.points.map((p) => p.y)).toEqual(['1', '2', '3']);
    }
    const r = await reports.get('quotations_expiring', {});
    expect(r.rows.map((row) => row.currency)).toEqual(['NPR', 'USD', 'NPR']);
    expect(r.rows.map((row) => row.daysLeft)).toEqual([5, 12, 25]);
    expect((await reports.get('quotations_expiring', { currency: 'USD' })).rows).toHaveLength(1);
    expect((await reports.get('quotations_expiring', { owner: U.s2 })).rows).toHaveLength(0);
  });
});
