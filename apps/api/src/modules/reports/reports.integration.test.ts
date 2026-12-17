// Integration tests of the reports hub (US-133, unit C03) on a real Postgres. Real: migrations, the reporting views,
// queries as bos_app, ReportsService with the registrations of ReportsModule. Faked: the request context (caller).
// Every test seeds its own legal entity, so one test's deals never reach another's totals. Tenant B has one deal of
// its own; a tenant-B caller of every report sees that deal and none of tenant A's rows (ruling R-83).
// Run: pnpm --filter @bos/api exec vitest run src/modules/reports/reports.integration.test.ts
import 'reflect-metadata';

import { type ReportResult, ReportListItemSchema, ReportResultSchema } from '@bos/contracts';
import { createStaffUser, opportunities } from '@bos/db';
import { and, eq, notInArray, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import {
  U,
  appPool,
  as,
  db,
  failure,
  freshEntity,
  idpA,
  ownerB,
  reports,
  roleGrants,
  run,
  scopeA,
  scopeB,
  seedDeal,
  seedQuotation,
} from './test/harness';

const totalCount = (r: ReportResult) => r.rows.reduce((n, row) => n + Number(row.count), 0);
const values = (r: ReportResult) => r.rows.map((row) => `${row.currency} ${row.value}`).sort();

describe('list', () => {
  it('the hub lists the registered entries for management', () => {
    as(U.boss, roleGrants('management'), scopeA);
    const items = ReportListItemSchema.array().parse(reports.list());
    expect(items.map((i) => i.key).sort()).toEqual([
      'approval_aging',
      'collections',
      'invoiced_revenue',
      'lost_deals',
      'pipeline',
      'project_status',
      'quotations',
      'quotations_expiring',
      'receivables_aging',
    ]);
    for (const item of items) expect(item.definition.length).toBeGreaterThan(0);
  });
});

describe('reach', () => {
  it('a salesperson sees only own deals', async () => {
    const scope = await freshEntity();
    await seedDeal(scope, { owner: U.s1, value: '100.00' });
    await seedDeal(scope, { owner: U.s2, value: '200.00' });
    as(U.s1, new Map([['reports.commercial.read', 'own']]), scope);
    const result = ReportResultSchema.parse(await run('pipeline'));
    expect(totalCount(result)).toBe(1);
    expect(values(result)).toEqual(['NPR 100.00']);
  });

  it('the caller without the permission gets 403', async () => {
    as(U.s1, new Map([['crm.opportunity.read', 'all']]), await freshEntity());
    expect(await failure(() => run('pipeline'))).toMatchObject({ status: 403, code: 'forbidden' });
  });
});

describe('filters', () => {
  it('filters by expected close month, owner, source and currency', async () => {
    const scope = await freshEntity();
    // One deal per stage, so each row of the by-stage report is one deal.
    await seedDeal(scope, {
      stage: 'qualified',
      expectedClose: '2026-11-17',
      owner: U.s1,
      source: 'website',
      currency: 'NPR',
      value: '10.00',
    });
    await seedDeal(scope, {
      stage: 'requirement_received',
      expectedClose: '2026-12-03',
      owner: U.s2,
      source: 'website',
      currency: 'USD',
      value: '20.00',
    });
    await seedDeal(scope, {
      stage: 'proposal_sent',
      expectedClose: '2026-11-30',
      owner: U.s2,
      source: 'referral',
      currency: 'USD',
      value: '30.00',
    });
    await seedDeal(scope, {
      stage: 'negotiation',
      expectedClose: '2026-12-01',
      owner: U.s1,
      source: 'referral',
      currency: 'NPR',
      value: '40.00',
    });
    as(U.boss, roleGrants('management'), scope);

    expect(values(await run('pipeline'))).toEqual([
      'NPR 10.00',
      'NPR 40.00',
      'USD 20.00',
      'USD 30.00',
    ]);
    expect(values(await run('pipeline', { from: '2026-12-10' }))).toEqual([
      'NPR 40.00',
      'USD 20.00',
    ]);
    expect(values(await run('pipeline', { to: '2026-11-05' }))).toEqual(['NPR 10.00', 'USD 30.00']);
    expect(values(await run('pipeline', { owner: U.s1 }))).toEqual(['NPR 10.00', 'NPR 40.00']);
    expect(values(await run('pipeline', { source: 'website' }))).toEqual([
      'NPR 10.00',
      'USD 20.00',
    ]);
    expect(values(await run('pipeline', { currency: 'USD' }))).toEqual(['USD 20.00', 'USD 30.00']);
  });

  it('quotations filter by issue date and ignore source', async () => {
    const scope = await freshEntity();
    await seedQuotation(scope, { issueDate: '2026-11-01' });
    await seedQuotation(scope, { issueDate: '2026-12-01' });
    as(U.boss, roleGrants('management'), scope);

    expect(totalCount(await run('quotations', { from: '2026-11-15' }))).toBe(1);
    expect(totalCount(await run('quotations', { to: '2026-11-15' }))).toBe(1);
    expect(totalCount(await run('quotations', { source: 'website' }))).toBe(2);
  });

  it('a bar opens the filtered list', async () => {
    const scope = await freshEntity();
    await seedDeal(scope, { stage: 'negotiation', owner: U.s2 });
    as(U.boss, roleGrants('management'), scope);

    const byStage = await run('pipeline');
    expect(byStage.series.flatMap((s) => s.points.map((p) => p.href))).toEqual([
      '/opportunities?stage=negotiation',
    ]);
    const byOwner = await run('pipeline', { groupBy: 'owner' });
    expect(byOwner.series.flatMap((s) => s.points.map((p) => p.href))).toEqual([
      `/opportunities?owner=${U.s2}`,
    ]);
  });
});

describe('totals and currencies', () => {
  it('totals equal the deal list for the same filter', async () => {
    const scope = await freshEntity();
    for (const stage of [
      'qualified',
      'requirement_received',
      'proposal_sent',
      'negotiation',
      'on_hold',
    ] as const) {
      await seedDeal(scope, { stage });
    }
    // Won needs the quotation it was won on: the quotation's own deal moves to Won.
    const won = await seedQuotation(scope, { issueDate: '2026-11-01' });
    await withTx(
      db,
      scope,
      systemActor('test'),
      async (tx) =>
        await tx.execute(
          sql`UPDATE app.opportunities o
                 SET stage = 'won', won_quotation_version_id = q.current_version_id
                FROM app.quotations q
               WHERE q.id = ${won} AND o.id = q.opportunity_id`,
        ),
    );
    as(U.boss, roleGrants('management'), scope);

    const listed = await withTx(
      db,
      scope,
      systemActor('test'),
      async (tx) =>
        await tx.$count(
          opportunities,
          and(
            eq(opportunities.tenantId, scope.tenantId),
            eq(opportunities.organizationId, scope.organizationId),
            notInArray(opportunities.stage, ['won', 'lost']),
          ),
        ),
    );
    expect(listed).toBe(5);
    expect(totalCount(await run('pipeline'))).toBe(listed);
  });

  it('currencies are never summed', async () => {
    const scope = await freshEntity();
    await seedDeal(scope, { stage: 'negotiation', value: '100.00', currency: 'NPR' });
    await seedDeal(scope, { stage: 'negotiation', value: '5.00', currency: 'USD' });
    as(U.boss, roleGrants('management'), scope);

    const result = await run('pipeline');
    expect(result.rows).toHaveLength(2);
    expect(result.series.map((s) => s.currency)).toEqual(['NPR', 'USD']);
    expect(result.rows.some((row) => row.value === '105.00')).toBe(false);
    expect(values(result)).toEqual(['NPR 100.00', 'USD 5.00']);
  });
});

describe('errors', () => {
  it('unknown key, link key and bad grouping', async () => {
    as(U.boss, roleGrants('management'), scopeA);
    for (const key of ['nope', 'lost_deals']) {
      expect(await failure(() => run(key))).toMatchObject({
        status: 404,
        code: 'report_not_found',
      });
    }
    expect(await failure(() => run('pipeline', { groupBy: 'status' }))).toEqual({
      status: 400,
      code: 'invalid_group_by',
      details: { allowed: ['stage', 'owner'] },
    });
  });
});

describe('tenants', () => {
  it('a caller of another tenant gets none of tenant A rows from any report', async () => {
    const scope = await freshEntity();
    await seedDeal(scope, { stage: 'negotiation', value: '100.00' });
    await seedQuotation(scope, { issueDate: '2026-11-01' });
    as(U.boss, roleGrants('management'), scope);
    expect(totalCount(await run('pipeline'))).toBe(2);
    expect(totalCount(await run('quotations'))).toBe(1);

    as(ownerB, roleGrants('management'), scopeB);
    const keys = reports
      .list()
      .filter((item) => item.href === null)
      .map((item) => item.key);
    expect(keys.sort()).toEqual([
      'approval_aging',
      'collections',
      'invoiced_revenue',
      'pipeline',
      'project_status',
      'quotations',
      'quotations_expiring',
    ]);
    const groupings: Record<string, readonly string[]> = {
      pipeline: ['stage', 'owner'],
      quotations: ['status', 'value'],
    };
    for (const key of keys) {
      if (groupings[key] === undefined) {
        expect(ReportResultSchema.parse(await run(key)).rows).toEqual([]);
        continue;
      }
      for (const groupBy of groupings[key] ?? []) {
        const result = ReportResultSchema.parse(await run(key, { groupBy }));
        const seen = result.rows.map((row) => `${row.currency} ${row.count}`);
        expect(seen, `${key} by ${groupBy}`).toEqual(key === 'pipeline' ? ['NPR 1'] : []);
      }
    }
    expect(values(await run('pipeline'))).toEqual(['NPR 777.00']);
  });
});

describe('owners', () => {
  it('owners who share a name keep their own bar and link', async () => {
    const scope = await freshEntity();
    const hari1 = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
    const hari2 = (await createStaffUser(appPool, { ...scopeA, idpOrgId: idpA })).userId;
    await withTx(
      db,
      scopeA,
      systemActor('test'),
      async (tx) =>
        await tx.execute(
          sql`UPDATE app.users SET display_name = 'Hari' WHERE id IN (${hari1}, ${hari2})`,
        ),
    );
    await seedDeal(scope, { owner: hari1, value: '100.00' });
    await seedDeal(scope, { owner: hari2, value: '200.00' });
    as(U.boss, roleGrants('management'), scope);

    const result = await run('pipeline', { groupBy: 'owner' });
    const points = result.series.flatMap((s) => s.points);
    expect(points.map((p) => p.y).sort()).toEqual(['100.00', '200.00']);
    expect(new Set(points.map((p) => p.x)).size).toBe(2);
    expect(points.map((p) => p.href).sort()).toEqual(
      [`/opportunities?owner=${hari1}`, `/opportunities?owner=${hari2}`].sort(),
    );
    for (const point of points) expect(point.x.startsWith('Hari (')).toBe(true);
  });
});
