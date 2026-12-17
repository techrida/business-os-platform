// C13: real migrated Postgres, pricing, draft persistence and revision; only request identity and NPR FX are faked.
// Run: pnpm --filter @bos/api exec vitest run src/modules/quotations/drafting/line-items.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  QuotationLineFromItemSchema,
  type Currency,
  type Permission,
  type Scope,
} from '@bos/contracts';
import {
  catalogCategories,
  catalogItemPrices,
  catalogItems,
  quotations,
  salesUnits,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import type { ApprovalsService } from '../../approvals/requests.service';
import { PricingService } from '../pricing/pricing.service';
import { DraftingService } from './drafting.service';
import { lineFromItem } from './line-from-item';
import {
  goldenCreateBody,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from './quotation.fixture';
import { ReviseService } from './revise.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });
let testDb: TestDatabase;
let app: Pool;
let rls: Pool;
let db: QuotationFixtureDb;
let rlsDb: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let service: DraftingService;
let revise: ReviseService;

function principalOf(cost = true): Principal {
  const grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.sales)) as Map<Permission, Scope>;
  if (!cost) grants.delete('quotation.cost.read');
  return {
    userId: f.ownerUserId,
    zitadelUserId: 'z-sales',
    ...scopeA,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: ['sales'],
    departmentId: null,
    status: 'active',
    grants,
  };
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  app = new Pool({ connectionString: testDb.appNoRlsUrl, max: 4 });
  rls = new Pool({ connectionString: testDb.appUrl, max: 2 });
  db = drizzle({ client: app });
  rlsDb = drizzle({ client: rls });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  const caller = {
    current: () => ({
      scope: scopeA,
      actor: { kind: 'user' as const, id: f.ownerUserId, correlationId: 'items-test' },
      principal: principalOf(),
    }),
  };
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const result = can(principalOf(), action, ref);
      if (!result.allowed)
        throw new ForbiddenException({ code: 'forbidden', reason: result.reason });
    },
  } as unknown as AuthzService;
  const money = {
    toNprSnapshot: () => Promise.reject(new Error('NPR must not use FX')),
  } as unknown as MoneyService;
  const pricing = new PricingService(money);
  const settings = new SettingsService(db);
  const audit = new AuditService(db);
  service = new DraftingService(
    db,
    new NumberingService(),
    pricing,
    authz,
    audit,
    caller,
    new CurrencyEnabledService(settings),
  );
  revise = new ReviseService(
    db,
    pricing,
    settings,
    {} as ApprovalsService,
    authz,
    audit,
    caller,
    () => new Date('2026-12-11T06:00:00Z'),
  );
});
afterAll(async () => {
  await rls?.end();
  await app?.end();
  await testDb?.drop();
});

async function seedItem(
  over: {
    name?: string;
    itemType?: 'stock' | 'non_stock' | 'service';
    hsCode?: string | null;
    standardCost?: string | null;
    status?: 'active' | 'retired';
    prices?: { currency: Currency; unitPrice: string; effectiveFrom: string }[];
  } = {},
  fixture = f,
) {
  const scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const [unit] = await tx
      .select({ id: salesUnits.id })
      .from(salesUnits)
      .where(and(eq(salesUnits.tenantId, scope.tenantId), eq(salesUnits.code, 'pcs')));
    let categoryId: string | undefined;
    if (over.itemType === 'stock') {
      const [category] = await tx
        .insert(catalogCategories)
        .values({
          tenantId: scope.tenantId,
          code: `CAT-${randomUUID().slice(0, 8)}`,
          name: 'Hardware',
        })
        .returning();
      categoryId = category!.id;
    }
    const [item] = await tx
      .insert(catalogItems)
      .values({
        tenantId: scope.tenantId,
        code: `IT-${randomUUID().slice(0, 8)}`,
        name: over.name ?? 'Router',
        itemType: over.itemType ?? 'non_stock',
        unitId: unit!.id,
        ...(categoryId ? { categoryId } : {}),
        hsCode: over.hsCode ?? null,
        defaultTaxCodeId: fixture.taxCodeVat13Id,
        standardCost: over.standardCost ?? null,
        status: over.status ?? 'active',
        retiredAt: over.status === 'retired' ? new Date() : null,
      })
      .returning();
    for (const price of over.prices ?? [])
      await tx.insert(catalogItemPrices).values({
        tenantId: scope.tenantId,
        itemId: item!.id,
        ...price,
        createdBy: fixture.ownerUserId,
      });
    return { itemId: item!.id, unitId: unit!.id };
  });
}
const prices = [
  { currency: 'NPR' as const, unitPrice: '1000.00', effectiveFrom: '2026-01-01' },
  { currency: 'NPR' as const, unitPrice: '1250.00', effectiveFrom: '2026-06-01' },
  { currency: 'NPR' as const, unitPrice: '9999.00', effectiveFrom: '2099-01-01' },
  { currency: 'USD' as const, unitPrice: '10.00', effectiveFrom: '2026-01-01' },
];
const fromItem = (id: string, currency: Currency = 'NPR', cost = true) =>
  withTx(
    rlsDb,
    scopeA,
    systemActor('test'),
    (tx) => lineFromItem(tx, scopeA, principalOf(cost), { catalogItemId: id, currency }),
    READ_ONLY,
  );
const line = (catalogItemId?: string) => ({
  ...(catalogItemId ? { catalogItemId } : {}),
  description: catalogItemId ? 'Router' : 'Site visit',
  uom: catalogItemId ? 'pcs' : 'job',
  quantity: catalogItemId ? '2' : '1',
  unitPrice: catalogItemId ? '1250.00' : '500.00',
  taxCodeId: f.taxCodeVat13Id,
});
const smallBody = () => goldenCreateBody(f, { lines: [line()], discount: undefined });
const createMixed = (id: string) =>
  service.create({ ...smallBody(), lines: [line(id), line()] }, `items-${randomUUID()}`);
const versionOf = (q: { id: string; currentVersionId: string }) =>
  service.getVersion(q.id, q.currentVersionId);
async function retire(id: string) {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .update(catalogItems)
      .set({ status: 'retired', retiredAt: new Date() })
      .where(and(eq(catalogItems.tenantId, scopeA.tenantId), eq(catalogItems.id, id))),
  );
}

describe('values from the tenant catalogue', () => {
  it('L1 copies name, unit, price in force, tax, HS and cost', async () => {
    const { itemId } = await seedItem({ hsCode: '84713000', standardCost: '900.00', prices });
    expect(QuotationLineFromItemSchema.parse(await fromItem(itemId))).toEqual({
      catalogItemId: itemId,
      description: 'Router',
      uom: 'pcs',
      unitPrice: '1250.00',
      taxCodeId: f.taxCodeVat13Id,
      hsCode: '84713000',
      supplyKind: 'goods',
      unitCost: '900.00',
    });
  });
  it('L2 no cost for a caller without quotation.cost.read', async () => {
    const { itemId } = await seedItem({ standardCost: '900.00', prices });
    expect(await fromItem(itemId, 'NPR', false)).toMatchObject({
      unitCost: null,
      unitPrice: '1250.00',
      description: 'Router',
    });
  });
  it('L3 a service has no HS code and is a service', async () => {
    const { itemId } = await seedItem({
      itemType: 'service',
      prices: [{ currency: 'NPR', unitPrice: '500.00', effectiveFrom: '2026-01-01' }],
    });
    expect(await fromItem(itemId)).toMatchObject({
      supplyKind: 'service',
      hsCode: null,
      unitPrice: '500.00',
    });
  });
  it('L4 no price in that currency gives a null price', async () => {
    const { itemId } = await seedItem({ prices });
    expect(await fromItem(itemId, 'INR')).toMatchObject({ unitPrice: null });
  });
  it('L5 a retired item is refused', async () => {
    const { itemId } = await seedItem({ status: 'retired' });
    await expect(fromItem(itemId)).rejects.toMatchObject({
      status: 409,
      response: { code: 'catalog_item_retired' },
    });
  });
  it("L6 an unknown id or another tenant's item is not found", async () => {
    const other = await seedQuotationFixture(db);
    const { itemId } = await seedItem({}, other);
    for (const id of [randomUUID(), itemId])
      await expect(fromItem(id)).rejects.toMatchObject({
        status: 404,
        response: { code: 'not_found' },
      });
    await expect(
      service.create({ ...smallBody(), lines: [line(itemId)] }, randomUUID()),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'catalog_item_not_found', details: { lineNo: '1' } },
    });
  });
  it('a stock item gives no cost', async () => {
    const { itemId } = await seedItem({ itemType: 'stock', hsCode: '8471' });
    expect(await fromItem(itemId)).toMatchObject({ supplyKind: 'goods', unitCost: null });
  });
});

describe('catalogue identities on quotation drafts', () => {
  it('I1 a draft with one item line and one free-text line is priced and saved', async () => {
    const { itemId } = await seedItem({ prices });
    const version = await versionOf(await createMixed(itemId));
    expect(version.lines.map((l) => l.catalogItemId)).toEqual([itemId, null]);
    expect(version.totals.subtotal).toBe('3000.00');
  });
  it('I2 an id that is no item is refused with 400', async () => {
    const before = await db
      .select({ id: quotations.id })
      .from(quotations)
      .where(eq(quotations.tenantId, scopeA.tenantId));
    await expect(createMixed(randomUUID())).rejects.toMatchObject({
      status: 400,
      response: { code: 'catalog_item_not_found', details: { lineNo: '1' } },
    });
    expect(
      await db
        .select({ id: quotations.id })
        .from(quotations)
        .where(eq(quotations.tenantId, scopeA.tenantId)),
    ).toHaveLength(before.length);
  });
  it('I3 a retired item cannot be put on a draft', async () => {
    const { itemId } = await seedItem({ status: 'retired' });
    await expect(
      service.create({ ...smallBody(), lines: [line(), line(itemId)] }, randomUUID()),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'catalog_item_retired', details: { lineNo: '2' } },
    });
  });
  it('I4 a later item edit leaves the line unchanged', async () => {
    const { itemId } = await seedItem({ prices });
    const q = await createMixed(itemId);
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx
        .update(catalogItems)
        .set({ name: 'Router v2' })
        .where(and(eq(catalogItems.tenantId, scopeA.tenantId), eq(catalogItems.id, itemId)));
      await tx.insert(catalogItemPrices).values({
        tenantId: scopeA.tenantId,
        itemId,
        currency: 'NPR',
        unitPrice: '1500.00',
        effectiveFrom: '2026-02-01',
        createdBy: f.ownerUserId,
      });
    });
    expect((await versionOf(q)).lines[0]).toMatchObject({
      description: 'Router',
      unitPrice: '1250.00',
    });
  });
  it('I5 an old line keeps a retired item through a save and a revision', async () => {
    const { itemId } = await seedItem({ prices });
    const q = await createMixed(itemId);
    await retire(itemId);
    let version = await versionOf(q);
    await service.updateDraft(q.id, q.currentVersionId, {
      expectedVersion: version.version,
      scope: 'Phase 1',
    });
    version = await versionOf(q);
    await service.updateDraft(q.id, q.currentVersionId, {
      expectedVersion: version.version,
      lines: [{ ...line(itemId), quantity: '3' }, line()],
    });
    expect((await versionOf(q)).lines[0]).toMatchObject({
      catalogItemId: itemId,
      description: 'Router',
      quantity: '3.0000',
    });
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.quotation_versions SET status = 'submitted', submitted_at = now(), version = version + 1, content_sha256 = sha256('content'::bytea), snapshot_sha256 = sha256('snapshot'::bytea) WHERE id = ${q.currentVersionId} AND tenant_id = ${scopeA.tenantId}`,
      );
      await tx.execute(
        sql`UPDATE app.quotation_versions SET status = 'approved', approved_at = now(), version = version + 1 WHERE id = ${q.currentVersionId} AND tenant_id = ${scopeA.tenantId}`,
      );
    });
    version = await versionOf(q);
    const revision = await revise.revise(
      q.id,
      { expectedVersion: version.version, reason: 'Customer changes' },
      randomUUID(),
    );
    expect(revision.lines[0]).toMatchObject({
      catalogItemId: itemId,
      description: 'Router',
      quantity: '3.0000',
    });
  });
  it('I6 a save may not add a retired item the version did not have', async () => {
    const { itemId } = await seedItem({ prices });
    const q = await createMixed(itemId);
    const other = await seedItem({ name: 'Old switch', status: 'retired' });
    const before = await versionOf(q);
    await expect(
      service.updateDraft(q.id, q.currentVersionId, {
        expectedVersion: before.version,
        lines: [line(itemId), line(), { ...line(other.itemId), description: 'Old switch' }],
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'catalog_item_retired', details: { lineNo: '3' } },
    });
    expect(await versionOf(q)).toEqual(before);
  });
});
