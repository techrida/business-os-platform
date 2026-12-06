// Integration tests of the tax-code and payment-term Settings routes (F1-Q49) on a real Postgres (Testcontainers,
// needs Docker in WSL). Real: migrations (the no-overlap EXCLUDE, the audit triggers), MasterDataService,
// AuditService, the pricing reader loadTaxCodePeriods, and the controller behind the production body parser and
// error filter. Faked: the request context (scope and actor from the harness) and the grant check, which
// master-data.controller.test.ts covers.
// Run: pnpm --filter @bos/api exec vitest run src/modules/quotations/reference/master-data.integration.test.ts
import 'reflect-metadata';

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  AdminPaymentTermSchema,
  AdminTaxCodeSchema,
  ErrorBodySchema,
  SalesLineOptionsSchema,
  PaymentTermSchema,
  TaxCodeSchema,
} from '@bos/contracts';
import { resolveTaxCode } from '@bos/money-rules';
import { createTenantWithEntity, salesLineSuggestions, taxCodes } from '@bos/db';
import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { configureApp } from '../../../app.setup';
import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import * as transactions from '../../../platform/db/tx';
import { systemActor, withTx } from '../../../platform/db/tx';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import { startHarness, type Harness } from '../../leads/test/harness';
import { loadTaxCodePeriods } from '../pricing/tax-codes.resolver';
import type { MasterDataCaller } from './master-data.caller';
import { MasterDataController } from './master-data.controller';
import { MasterDataService } from './master-data.service';
import { ReferenceController } from './reference.controller';
import { ReferenceService } from './reference.service';
import { kathmanduDay } from './reference.types';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;
let app: INestApplication;
let baseUrl: string;
/** The editor check the faked caller runs; a test swaps it to act as a caller without the grant. */
let editorCheck: () => void = () => undefined;

const shift = (day: string, delta: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};
const today = kathmanduDay(new Date());

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  h.as('boss', 'founder');
  const caller = {
    current: () => {
      const { scope, actor } = h.caller.current();
      return { scope, actor };
    },
    assertEditor: () => editorCheck(),
  } as unknown as MasterDataCaller;
  const masterData = new MasterDataService(h.db, new AuditService(h.db), caller);
  const reference = new ReferenceService(h.db, { tenantId: () => h.tenantId }, {
    assert: () => undefined,
  } as unknown as AuthzService);
  const moduleRef = await Test.createTestingModule({
    controllers: [MasterDataController, ReferenceController],
    providers: [
      { provide: MasterDataService, useValue: masterData },
      { provide: ReferenceService, useValue: reference },
    ],
  }).compile();
  app = moduleRef.createNestApplication({ rawBody: true, logger: false });
  configureApp(app);
  app.useGlobalFilters(new ErrorBodyFilter());
  await app.listen(0, '127.0.0.1');
  baseUrl = `http://127.0.0.1:${((app.getHttpServer() as Server).address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await h?.stop();
});

const code = (body: unknown) => AdminTaxCodeSchema.parse(body);

describe('tax codes', () => {
  it('adds a code from today that the quotation form offers at once', async () => {
    const res = await request(baseUrl).post('/v1/admin/tax-codes').send({
      code: 'WP4VAT',
      name: 'VAT 13%',
      kind: 'vat',
      rate: '13',
      creditable: true,
      effectiveFrom: today,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(code(res.body)).toMatchObject({ code: 'WP4VAT', current: { rate: '13' }, endsOn: null });
    const offered = z
      .array(TaxCodeSchema)
      .parse((await request(baseUrl).get('/v1/tax-codes')).body);
    expect(offered.map((t) => t.code)).toContain('WP4VAT');
  });

  it('refuses the same code twice, and a start before today', async () => {
    const again = await request(baseUrl)
      .post('/v1/admin/tax-codes')
      .send({
        code: 'WP4VAT',
        name: 'Again',
        kind: 'vat',
        rate: '10',
        creditable: true,
        effectiveFrom: shift(today, 3),
      });
    expect(again.status).toBe(409);
    expect(ErrorBodySchema.parse(again.body).error.message).toContain('already exists');
    const early = await request(baseUrl)
      .post('/v1/admin/tax-codes')
      .send({
        code: 'WP4OLD',
        name: 'Old',
        kind: 'vat',
        rate: '10',
        creditable: true,
        effectiveFrom: shift(today, -1),
      });
    expect(early.status).toBe(400);
  });

  it('changes the rate forward only: the old period keeps its rate and pricing picks by issue day', async () => {
    const list = z
      .array(AdminTaxCodeSchema)
      .parse((await request(baseUrl).get('/v1/admin/tax-codes')).body);
    const before = list.find((c) => c.code === 'WP4VAT')!;
    const from = shift(today, 10);

    const stale = await request(baseUrl).post('/v1/admin/tax-codes/WP4VAT/changes').send({
      name: 'VAT 15%',
      rate: '15',
      creditable: true,
      effectiveFrom: from,
      expectedPeriodId: before.latest.id,
      expectedVersion: 99,
    });
    expect(stale.status).toBe(409);

    const res = await request(baseUrl).post('/v1/admin/tax-codes/WP4VAT/changes').send({
      name: 'VAT 15%',
      rate: '15',
      creditable: true,
      effectiveFrom: from,
      expectedPeriodId: before.latest.id,
      expectedVersion: before.latest.version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const after = code(res.body);

    // A dialog opened before that change still shows the old period at version 1, the version the new period starts
    // at. Its change (back to 13%) or retirement names the old period, so both are refused and nothing is written.
    expect(after.latest.version).toBe(before.latest.version);
    const fromOldDialog = await request(baseUrl)
      .post('/v1/admin/tax-codes/WP4VAT/changes')
      .send({
        name: 'VAT 13%',
        rate: '13',
        creditable: true,
        effectiveFrom: shift(from, 5),
        expectedPeriodId: before.latest.id,
        expectedVersion: before.latest.version,
      });
    expect(fromOldDialog.status, JSON.stringify(fromOldDialog.body)).toBe(409);
    const retireFromOldDialog = await request(baseUrl)
      .post('/v1/admin/tax-codes/WP4VAT/retire')
      .send({
        effectiveTo: shift(from, 5),
        expectedPeriodId: before.latest.id,
        expectedVersion: before.latest.version,
      });
    expect(retireFromOldDialog.status, JSON.stringify(retireFromOldDialog.body)).toBe(409);
    const unchanged = z
      .array(AdminTaxCodeSchema)
      .parse((await request(baseUrl).get('/v1/admin/tax-codes')).body)
      .find((c) => c.code === 'WP4VAT')!;
    expect(unchanged.periods).toEqual(after.periods);
    expect(after.periods.map((p) => [p.rate, p.effectiveFrom, p.effectiveTo])).toEqual([
      ['13', today, from],
      ['15', from, null],
    ]);
    expect(after.current?.id).toBe(before.latest.id);
    expect(after.next?.rate).toBe('15');

    // The row an issued document names keeps its rate (bills, orders and sourcing read rate_bp by id).
    const [kept] = await h.db
      .select({ rateBp: taxCodes.rateBp })
      .from(taxCodes)
      .where(and(eq(taxCodes.tenantId, h.tenantId), eq(taxCodes.id, before.latest.id)));
    expect(kept?.rateBp).toBe(1300);

    // Quotation pricing loads every period of the code and picks the one in force on the issue day.
    const periods = await loadTaxCodePeriods(h.db, h.tenantId, [before.latest.id]);
    const asPricing = periods.map((p) => ({
      code: p.code,
      kind: p.kind,
      rateBp: p.rateBp,
      creditable: p.creditable,
      effectiveFrom: p.effectiveFrom,
      effectiveTo: p.effectiveTo,
    }));
    expect(resolveTaxCode(asPricing, 'WP4VAT', shift(from, -1)).rateBp).toBe(1300);
    expect(resolveTaxCode(asPricing, 'WP4VAT', from).rateBp).toBe(1500);
  });

  it('retires a code: not offered from that day, and no further change', async () => {
    const list = z
      .array(AdminTaxCodeSchema)
      .parse((await request(baseUrl).get('/v1/admin/tax-codes')).body);
    const current = list.find((c) => c.code === 'WP4VAT')!;
    const retireOn = shift(today, 20);
    const res = await request(baseUrl).post('/v1/admin/tax-codes/WP4VAT/retire').send({
      effectiveTo: retireOn,
      expectedPeriodId: current.latest.id,
      expectedVersion: current.latest.version,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(code(res.body).endsOn).toBe(retireOn);

    const change = await request(baseUrl)
      .post('/v1/admin/tax-codes/WP4VAT/changes')
      .send({
        name: 'VAT 16%',
        rate: '16',
        creditable: true,
        effectiveFrom: shift(today, 30),
        expectedPeriodId: code(res.body).latest.id,
        expectedVersion: code(res.body).latest.version,
      });
    expect(change.status).toBe(409);
  });

  it('answers 404 for a code the tenant does not have', async () => {
    const res = await request(baseUrl)
      .post('/v1/admin/tax-codes/NOPE/retire')
      .send({
        effectiveTo: shift(today, 5),
        expectedPeriodId: '00000000-0000-4000-8000-000000000001',
        expectedVersion: 1,
      });
    expect(res.status).toBe(404);
  });
});

describe('cancelling a scheduled tax change (R-44)', () => {
  it('cancelling a scheduled change restores the earlier rate', async () => {
    const created = await request(baseUrl).post('/v1/admin/tax-codes').send({
      code: 'K2VAT',
      name: 'VAT 13%',
      kind: 'vat',
      rate: '13',
      creditable: true,
      effectiveFrom: today,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const first = code(created.body);
    const changed = await request(baseUrl)
      .post('/v1/admin/tax-codes/K2VAT/changes')
      .send({
        name: 'VAT 15%',
        rate: '15',
        creditable: true,
        effectiveFrom: shift(today, 1),
        expectedPeriodId: first.latest.id,
        expectedVersion: first.latest.version,
      });
    expect(changed.status, JSON.stringify(changed.body)).toBe(201);
    const scheduled = code(changed.body).latest;
    const body = { expectedPeriodId: scheduled.id, expectedVersion: scheduled.version };

    editorCheck = () => {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden' });
    };
    try {
      const forbidden = await request(baseUrl)
        .post('/v1/admin/tax-codes/K2VAT/changes/cancel')
        .send(body);
      expect(forbidden.status).toBe(403);
    } finally {
      editorCheck = () => undefined;
    }
    const untouched = z
      .array(AdminTaxCodeSchema)
      .parse((await request(baseUrl).get('/v1/admin/tax-codes')).body)
      .find((c) => c.code === 'K2VAT')!;
    expect(untouched.periods).toHaveLength(2);

    const res = await request(baseUrl).post('/v1/admin/tax-codes/K2VAT/changes/cancel').send(body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = code(res.body);
    expect(after.periods.map((p) => [p.rate, p.effectiveTo])).toEqual([['13', null]]);
    expect(after.endsOn).toBeNull();
    const events = await new AuditService(h.db).list(h.scopeA, {
      entityId: scheduled.id,
      limit: 10,
    });
    expect(events.map((e) => e.action)).toContain('tax_code.change_cancelled');

    const again = await request(baseUrl)
      .post('/v1/admin/tax-codes/K2VAT/changes/cancel')
      .send(body);
    expect(again.status).toBe(409);
    const unchanged = z
      .array(AdminTaxCodeSchema)
      .parse((await request(baseUrl).get('/v1/admin/tax-codes')).body)
      .find((c) => c.code === 'K2VAT')!;
    expect(unchanged.periods).toEqual(after.periods);
  });
});

describe('payment terms', () => {
  it('adds, renames, retires and restores a term; the quotation form follows', async () => {
    const created = await request(baseUrl)
      .post('/v1/admin/payment-terms')
      .send({ code: 'WP4NET45', name: 'Net 45', netDays: 45 });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const term = AdminPaymentTermSchema.parse(created.body);
    expect(term).toMatchObject({ netDays: 45, retired: false, version: 1 });

    const dupe = await request(baseUrl)
      .post('/v1/admin/payment-terms')
      .send({ code: 'WP4NET45B', name: ' net 45 ', netDays: 45 });
    expect(dupe.status).toBe(409);

    const renamed = await request(baseUrl)
      .patch(`/v1/admin/payment-terms/${term.id}`)
      .send({ name: 'Net 45 days', expectedVersion: 1 });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(AdminPaymentTermSchema.parse(renamed.body)).toMatchObject({
      name: 'Net 45 days',
      netDays: 45,
    });

    const stale = await request(baseUrl)
      .patch(`/v1/admin/payment-terms/${term.id}`)
      .send({ retired: true, expectedVersion: 1 });
    expect(stale.status).toBe(409);

    const retired = await request(baseUrl)
      .patch(`/v1/admin/payment-terms/${term.id}`)
      .send({ retired: true, expectedVersion: 2 });
    expect(retired.status).toBe(200);
    const offered = z
      .array(PaymentTermSchema)
      .parse((await request(baseUrl).get('/v1/payment-terms')).body);
    expect(offered.map((t) => t.id)).not.toContain(term.id);
    const all = z
      .array(AdminPaymentTermSchema)
      .parse((await request(baseUrl).get('/v1/admin/payment-terms')).body);
    expect(all.find((t) => t.id === term.id)?.retired).toBe(true);

    const restored = await request(baseUrl)
      .patch(`/v1/admin/payment-terms/${term.id}`)
      .send({ retired: false, expectedVersion: 3 });
    expect(restored.status).toBe(200);
  });
});

const Row = z.object({ id: z.string() }).passthrough();
const Rows = z.array(Row);
const rows = (body: unknown) => Rows.parse(body);

describe('sales classification lists', () => {
  it('edits and deletes catalog codes with version checks', async () => {
    const units = '/v1/admin/units';
    const created = await request(baseUrl).post(units).send({ code: 'pallet' }).expect(201);
    await request(baseUrl).post(units).send({ code: 'PALLET' }).expect(409);
    const path = units + '/' + Row.parse(created.body).id;
    const retired = await request(baseUrl)
      .patch(path)
      .send({ code: 'crate', expectedVersion: 1 })
      .expect(200);
    expect(retired.body).toMatchObject({ code: 'crate', version: 2 });
    await request(baseUrl).delete(path).send({ expectedVersion: 1 }).expect(409);
    await request(baseUrl).delete(path).send({ expectedVersion: 2 }).expect(204);
    const codes = '/v1/admin/hs-codes';
    const hs = await request(baseUrl)
      .post(codes)
      .send({ code: '8471.30.00', description: 'Computers' })
      .expect(201);
    expect(hs.body).toMatchObject({ code: '84713000', display: '8471.30.00', version: 1 });
    const changed = await request(baseUrl)
      .patch(codes + '/' + Row.parse(hs.body).id)
      .send({ description: 'Portable computers', code: '12345', expectedVersion: 1 })
      .expect(200);
    expect(changed.body).toMatchObject({
      code: '12345',
      version: 2,
      description: 'Portable computers',
    });
  });
});

it('promotes a suggestion once, updates its default and clears a separate suggestion', async () => {
  const { scope, actor } = h.caller.current();
  const insert = (title: string, unit: string) =>
    withTx(
      h.db,
      scope,
      actor,
      async (tx) =>
        (
          await tx
            .insert(salesLineSuggestions)
            .values({ tenantId: scope.tenantId, title, unit, hsCode: '85176200' })
            .returning()
        )[0]!.id,
    );
  const base = '/v1/admin/sales-line-suggestions';
  const first = await insert('Network hardware', 'roll');
  expect(rows((await request(baseUrl).get(base).expect(200)).body)[0]?.id).toBe(first);
  await request(baseUrl)
    .post(base + '/' + first + '/add')
    .expect(204);
  await request(baseUrl)
    .post(base + '/' + first + '/add')
    .expect(204);
  const second = await insert('NETWORK HARDWARE', 'pack');
  await request(baseUrl)
    .post(base + '/' + second + '/add')
    .expect(204);
  const defs = '/v1/admin/sales-line-defaults';
  const list = rows((await request(baseUrl).get(defs).expect(200)).body);
  expect(list).toHaveLength(1);
  const def = list[0]!;
  expect(def).toMatchObject({
    title: 'NETWORK HARDWARE',
    unit: 'pack',
    hsCode: '85176200',
    version: 2,
  });
  const requestScope = vi.spyOn(transactions, 'requestTx').mockReturnValue(h.caller.current());
  try {
    const response = await request(baseUrl).get('/v1/sales-line-options').expect(200);
    const options = SalesLineOptionsSchema.parse(response.body);
    expect(options.titles[0]).toBe('Network hardware');
    expect(options.units.slice(0, 2)).toEqual(['pack', 'roll']);
    expect(options.hsCodes[0]).toEqual({
      code: '85176200',
      display: '8517.62.00',
      description: 'Network hardware',
    });
    expect(options.defaults[0]).toEqual({
      title: 'NETWORK HARDWARE',
      unit: 'pack',
      hsCode: '85176200',
    });
    expect(options.hsMode).toBe('optional');
  } finally {
    requestScope.mockRestore();
  }
  const third = await insert('Cable', 'box');
  await request(baseUrl)
    .delete(base + '/' + third)
    .expect(204);
  expect((await request(baseUrl).get(base).expect(200)).body).toEqual([]);
  const titles = '/v1/admin/sales-line-titles';
  const row = Row.parse(
    (await request(baseUrl).post(titles).send({ title: 'Printer' }).expect(201)).body,
  );
  await request(baseUrl).post(titles).send({ title: 'PRINTER' }).expect(409);
  expect(rows((await request(baseUrl).get(titles).expect(200)).body)[0]?.id).toBe(row.id);
  await request(baseUrl)
    .patch(titles + '/' + row.id)
    .send({ title: 'Printer rental', expectedVersion: 1 })
    .expect(200);
  await request(baseUrl)
    .delete(titles + '/' + row.id)
    .send({ expectedVersion: 2 })
    .expect(204);
  await request(baseUrl)
    .patch(defs + '/' + def.id)
    .send({ hsCode: null, expectedVersion: 2 })
    .expect(200);
  await request(baseUrl)
    .delete(defs + '/' + def.id)
    .send({ expectedVersion: 3 })
    .expect(204);
});

it('isolates catalog updates, deletes and suggestion promotion by tenant', async () => {
  const { tenantId, organizationId } = await createTenantWithEntity(h.ownerPool as Pool);
  const scope = { tenantId, organizationId };
  const [foreignTitle, foreignSuggestion] = await withTx(
    h.db,
    scope,
    systemActor('other'),
    async (tx) => {
      const title = await tx.execute<{ id: string }>(
        sql`insert into app.sales_line_titles (tenant_id,title) values (${tenantId},'Other tenant') returning id`,
      );
      const [suggestion] = await tx
        .insert(salesLineSuggestions)
        .values({ tenantId, title: 'Other tenant', unit: 'can' })
        .returning();
      return [title.rows[0]!.id, suggestion!.id] as const;
    },
  );
  const path = '/v1/admin/sales-line-titles/' + foreignTitle;
  await request(baseUrl).patch(path).send({ title: 'Renamed', expectedVersion: 1 }).expect(404);
  await request(baseUrl).delete(path).send({ expectedVersion: 1 }).expect(404);
  expect(
    rows((await request(baseUrl).get('/v1/admin/sales-line-titles')).body).map((row) => row.id),
  ).not.toContain(foreignTitle);
  await request(baseUrl)
    .post('/v1/admin/sales-line-suggestions/' + foreignSuggestion + '/add')
    .expect(204);
  expect(
    await h.db
      .select()
      .from(salesLineSuggestions)
      .where(eq(salesLineSuggestions.id, foreignSuggestion)),
  ).toHaveLength(1);
});

it('promotes the complete 500-character document title', async () => {
  const title = 'A'.repeat(500);
  const { scope, actor } = h.caller.current();
  const [suggestion] = await withTx(h.db, scope, actor, (tx) =>
    tx
      .insert(salesLineSuggestions)
      .values({ tenantId: scope.tenantId, title, unit: 'sheet' })
      .returning(),
  );
  await request(baseUrl)
    .post('/v1/admin/sales-line-suggestions/' + suggestion!.id + '/add')
    .expect(204);
  expect(rows((await request(baseUrl).get('/v1/admin/sales-line-titles')).body)[0]?.title).toBe(
    title,
  );
  expect(rows((await request(baseUrl).get('/v1/admin/sales-line-defaults')).body)[0]?.title).toBe(
    title,
  );
});
