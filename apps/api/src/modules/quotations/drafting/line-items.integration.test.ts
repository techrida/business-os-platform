// Integration tests of the line-from-item rule and of item ids on draft bodies (C13), on a real Postgres
// (Testcontainers, needs Docker). Real: migrations as bos_owner, queries as bos_app, NumberingService, PricingService
// (NPR only) and the real AuditService. Faked: the request context and authz.assert, which still runs the real pure
// can() on a fake principal. The controller is tested separately.
// Run: pnpm --filter @bos/api exec vitest run src/modules/quotations/drafting/line-items.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type QuotationLineInput,
  type QuotationVersionDto,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  catalogItemPrices,
  catalogItems,
  createTenantWithEntity,
  quotations,
  salesUnits,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { PricingService } from '../pricing/pricing.service';
import { DraftingService } from './drafting.service';
import { ITEM_NOT_FOUND_MESSAGE, ITEM_RETIRED_MESSAGE, lineFromItem } from './line-from-item';
import {
  goldenCreateBody,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from './quotation.fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let service: DraftingService;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

const current: { grants: Map<Permission, Scope>; userId: string | null } = {
  grants: grantsOf('sales'),
  userId: null,
};
const userNow = (): string => current.userId ?? f.ownerUserId;
const principalNow = (): Principal => ({
  userId: userNow(),
  zitadelUserId: `z-${userNow()}`,
  ...scopeA,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants: current.grants,
});
const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: userNow(), correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
};
const money = {
  toNprSnapshot: () => Promise.reject(new Error('MoneyService is not used for NPR quotations')),
} as unknown as MoneyService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  service = new DraftingService(
    db,
    new NumberingService(),
    new PricingService(money),
    authz as unknown as AuthzService,
    new AuditService(db),
    caller,
    new CurrencyEnabledService(new SettingsService(db)),
  );
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  current.grants = grantsOf('sales');
  current.userId = null;
});

// ---------------------------------------------------------------------------------------- helpers

function principalOf(role: RoleKey, over: Partial<Principal> = {}): Principal {
  return {
    userId: f.ownerUserId,
    zitadelUserId: `z-${f.ownerUserId}`,
    ...scopeA,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: grantsOf(role),
    ...over,
  };
}

/** The failure `promise` rejects with; fails the test when it resolves. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

/** The HTTP response body of a Nest exception. */
function responseOf(error: unknown): unknown {
  return (error as BadRequestException).getResponse();
}

/** One sales unit per tenant, reused by every item of that tenant. */
async function unitFor(scope: TxScope): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scope.tenantId}, 'pcs')
          ON CONFLICT DO NOTHING`,
    );
    const [unit] = await tx
      .select({ id: salesUnits.id })
      .from(salesUnits)
      .where(and(eq(salesUnits.tenantId, scope.tenantId), eq(salesUnits.code, 'pcs')));
    return unit!.id;
  });
}

/** A catalogue item of `scope` (tenant A by default) with the given fields and dated prices. */
async function seedItem(
  over: {
    name?: string;
    itemType?: 'stock' | 'non_stock' | 'service';
    hsCode?: string | null;
    standardCost?: string | null;
    status?: 'active' | 'retired';
    prices?: { currency: 'NPR' | 'INR' | 'USD'; unitPrice: string; effectiveFrom: string }[];
  } = {},
  scope: TxScope = scopeA,
): Promise<{ itemId: string; unitId: string }> {
  const unitId = await unitFor(scope);
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(catalogItems)
      .values({
        tenantId: scope.tenantId,
        code: `IT-${randomUUID().slice(0, 8)}`,
        name: over.name ?? 'Router',
        itemType: over.itemType ?? 'non_stock',
        unitId,
        hsCode: over.hsCode ?? null,
        defaultTaxCodeId: scope.tenantId === f.tenantId ? f.taxCodeVat13Id : null,
        standardCost: over.standardCost ?? null,
        status: over.status ?? 'active',
        retiredAt: over.status === 'retired' ? new Date() : null,
      })
      .returning({ id: catalogItems.id });
    for (const price of over.prices ?? []) {
      await tx.insert(catalogItemPrices).values({
        tenantId: scope.tenantId,
        itemId: row!.id,
        currency: price.currency,
        unitPrice: price.unitPrice,
        effectiveFrom: price.effectiveFrom,
        createdBy: f.ownerUserId,
      });
    }
    return { itemId: row!.id, unitId };
  });
}

/** A one-line NPR draft, so a mixed quotation visibly adds a second line. */
const smallBody = () =>
  goldenCreateBody(f, {
    lines: [
      {
        description: 'Discovery',
        uom: 'lot',
        quantity: '1',
        unitPrice: '1000.00',
        taxCodeId: f.taxCodeVat13Id,
      },
    ],
    discount: undefined,
  });

/** One item line and one free-text line, priced 2 × 1250 + 500 = 3000. */
async function mixedDraft(): Promise<{ quotationId: string; versionId: string; itemId: string }> {
  const { itemId } = await seedItem({
    prices: [{ currency: 'NPR', unitPrice: '1250.00', effectiveFrom: '2026-01-01' }],
  });
  const dto = await service.create(
    {
      ...smallBody(),
      lines: [
        {
          catalogItemId: itemId,
          description: 'Router',
          uom: 'pcs',
          quantity: '2',
          unitPrice: '1250.00',
          taxCodeId: f.taxCodeVat13Id,
        },
        {
          description: 'Site visit',
          uom: 'job',
          quantity: '1',
          unitPrice: '500.00',
          taxCodeId: f.taxCodeVat13Id,
        },
      ],
    },
    `items-mixed-${randomUUID()}`,
  );
  return { quotationId: dto.id, versionId: dto.currentVersionId, itemId };
}

/** A stored line back as draft input, as the builder sends it. */
function lineInput(line: QuotationVersionDto['lines'][number], quantity = line.quantity) {
  return {
    ...(line.catalogItemId ? { catalogItemId: line.catalogItemId } : {}),
    description: line.description,
    uom: line.uom,
    ...(line.kind ? { kind: line.kind } : {}),
    ...(line.hsCode ? { hsCode: line.hsCode } : {}),
    quantity,
    unitPrice: line.unitPrice,
    ...(line.unitCost !== undefined && line.unitCost !== null ? { unitCost: line.unitCost } : {}),
    taxCodeId: line.taxCodeId,
  } satisfies QuotationLineInput;
}

const rowVersionOf = async (quotationId: string, versionId: string): Promise<number> =>
  (await service.getVersion(quotationId, versionId)).version;

const quotationCount = async (opportunityId: string): Promise<number> => {
  const rows = await db
    .select({ id: quotations.id })
    .from(quotations)
    .where(eq(quotations.opportunityId, opportunityId));
  return rows.length;
};

async function linesOf(quotationId: string, versionId: string) {
  return (await service.getVersion(quotationId, versionId)).lines;
}

// ------------------------------------------------------------------------- L: a line from an item

describe('lineFromItem', () => {
  it('copies name, unit, price in force, tax, HS and cost', async () => {
    const { itemId } = await seedItem({
      itemType: 'non_stock',
      hsCode: '84713000',
      standardCost: '900.00',
      prices: [
        { currency: 'NPR', unitPrice: '1000.00', effectiveFrom: '2026-01-01' },
        { currency: 'NPR', unitPrice: '1250.00', effectiveFrom: '2026-06-01' },
        { currency: 'NPR', unitPrice: '9999.00', effectiveFrom: '2099-01-01' },
        { currency: 'USD', unitPrice: '10.00', effectiveFrom: '2026-01-01' },
      ],
    });
    const line = await withTx(db, scopeA, systemActor('test'), (tx) =>
      lineFromItem(tx, scopeA, principalOf('sales'), { catalogItemId: itemId, currency: 'NPR' }),
    );
    expect(line).toEqual({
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

  it('gives no cost to a caller without quotation.cost.read', async () => {
    const { itemId } = await seedItem({
      itemType: 'non_stock',
      hsCode: '84713000',
      standardCost: '900.00',
      prices: [{ currency: 'NPR', unitPrice: '1250.00', effectiveFrom: '2026-06-01' }],
    });
    const grants = grantsOf('sales');
    grants.delete('quotation.cost.read');
    const line = await withTx(db, scopeA, systemActor('test'), (tx) =>
      lineFromItem(tx, scopeA, principalOf('sales', { grants }), {
        catalogItemId: itemId,
        currency: 'NPR',
      }),
    );
    expect(line.unitCost).toBeNull();
    expect(line.unitPrice).toBe('1250.00');
  });

  it('a service has no HS code and is a service', async () => {
    const { itemId } = await seedItem({
      itemType: 'service',
      prices: [{ currency: 'NPR', unitPrice: '500.00', effectiveFrom: '2026-01-01' }],
    });
    const line = await withTx(db, scopeA, systemActor('test'), (tx) =>
      lineFromItem(tx, scopeA, principalOf('sales'), { catalogItemId: itemId, currency: 'NPR' }),
    );
    expect(line).toMatchObject({ supplyKind: 'service', hsCode: null, unitPrice: '500.00' });
  });

  it('no price in that currency gives a null price', async () => {
    const { itemId } = await seedItem({
      prices: [{ currency: 'NPR', unitPrice: '1250.00', effectiveFrom: '2026-01-01' }],
    });
    const line = await withTx(db, scopeA, systemActor('test'), (tx) =>
      lineFromItem(tx, scopeA, principalOf('sales'), { catalogItemId: itemId, currency: 'INR' }),
    );
    expect(line.unitPrice).toBeNull();
  });

  it('a retired item is refused', async () => {
    const { itemId } = await seedItem({ status: 'retired' });
    const error = await failure(
      withTx(db, scopeA, systemActor('test'), (tx) =>
        lineFromItem(tx, scopeA, principalOf('sales'), { catalogItemId: itemId, currency: 'NPR' }),
      ),
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect(responseOf(error)).toEqual({
      code: 'catalog_item_retired',
      message: ITEM_RETIRED_MESSAGE,
    });
  });

  it('an unknown id or another tenant’s item is not found', async () => {
    const unknown = await failure(
      withTx(db, scopeA, systemActor('test'), (tx) =>
        lineFromItem(tx, scopeA, principalOf('sales'), {
          catalogItemId: randomUUID(),
          currency: 'NPR',
        }),
      ),
    );
    expect(unknown).toBeInstanceOf(NotFoundException);
    expect(responseOf(unknown)).toEqual({ code: 'not_found', message: ITEM_NOT_FOUND_MESSAGE });

    const other = await createTenantWithEntity(appPool);
    const scopeB: TxScope = { tenantId: other.tenantId, organizationId: other.organizationId };
    const { itemId } = await seedItem({}, scopeB);
    const foreign = await failure(
      withTx(db, scopeA, systemActor('test'), (tx) =>
        lineFromItem(tx, scopeA, principalOf('sales'), { catalogItemId: itemId, currency: 'NPR' }),
      ),
    );
    expect(foreign).toBeInstanceOf(NotFoundException);
    expect(responseOf(foreign)).toEqual({ code: 'not_found', message: ITEM_NOT_FOUND_MESSAGE });
  });
});

// ------------------------------------------------------------------------ I: item ids on drafts

describe('item ids on draft bodies', () => {
  it('a draft with one item line and one free-text line is priced and saved', async () => {
    const { quotationId, versionId, itemId } = await mixedDraft();
    const version = await service.getVersion(quotationId, versionId);
    expect(version.lines.map((line) => line.catalogItemId)).toEqual([itemId, null]);
    expect(version.totals.subtotal).toBe('3000.00');
  });

  it('an id that is no item is refused with 400', async () => {
    const before = await quotationCount(f.opportunityId);
    const error = await failure(
      service.create(
        {
          ...smallBody(),
          lines: [
            {
              catalogItemId: randomUUID(),
              description: 'Ghost',
              uom: 'pcs',
              quantity: '1',
              unitPrice: '10.00',
              taxCodeId: f.taxCodeVat13Id,
            },
          ],
        },
        `items-unknown-${randomUUID()}`,
      ),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect(responseOf(error)).toMatchObject({
      code: 'catalog_item_not_found',
      message: ITEM_NOT_FOUND_MESSAGE,
      details: { lineNo: '1' },
    });
    expect(await quotationCount(f.opportunityId)).toBe(before);
  });

  it('a retired item cannot be put on a draft', async () => {
    const { itemId } = await seedItem({ name: 'Old switch', status: 'retired' });
    const before = await quotationCount(f.opportunityId);
    const error = await failure(
      service.create(
        {
          ...smallBody(),
          lines: [
            {
              description: 'Site visit',
              uom: 'job',
              quantity: '1',
              unitPrice: '500.00',
              taxCodeId: f.taxCodeVat13Id,
            },
            {
              catalogItemId: itemId,
              description: 'Old switch',
              uom: 'pcs',
              quantity: '1',
              unitPrice: '100.00',
              taxCodeId: f.taxCodeVat13Id,
            },
          ],
        },
        `items-retired-${randomUUID()}`,
      ),
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect(responseOf(error)).toMatchObject({
      code: 'catalog_item_retired',
      message: ITEM_RETIRED_MESSAGE,
      details: { lineNo: '2' },
    });
    expect(await quotationCount(f.opportunityId)).toBe(before);
  });

  it('a later item edit leaves the line unchanged', async () => {
    const { quotationId, versionId, itemId } = await mixedDraft();
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx
        .update(catalogItems)
        .set({ name: 'Router v2', updatedAt: new Date() })
        .where(and(eq(catalogItems.tenantId, f.tenantId), eq(catalogItems.id, itemId)));
      await tx.insert(catalogItemPrices).values({
        tenantId: f.tenantId,
        itemId,
        currency: 'NPR',
        unitPrice: '1500.00',
        effectiveFrom: '2026-02-01',
        createdBy: f.ownerUserId,
      });
    });
    const [first] = await linesOf(quotationId, versionId);
    expect(first).toMatchObject({ description: 'Router', unitPrice: '1250.00' });
  });

  it('an old line keeps a retired item through a save and a revision', async () => {
    const { quotationId, versionId, itemId } = await mixedDraft();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx
        .update(catalogItems)
        .set({ status: 'retired', retiredAt: new Date(), updatedAt: new Date() })
        .where(and(eq(catalogItems.tenantId, f.tenantId), eq(catalogItems.id, itemId))),
    );
    const before = await rowVersionOf(quotationId, versionId);
    await expect(
      service.updateDraft(quotationId, versionId, { expectedVersion: before, scope: 'Phase 1' }),
    ).resolves.toMatchObject({ version: before + 1 });

    const current = await service.getVersion(quotationId, versionId);
    await expect(
      service.updateDraft(quotationId, versionId, {
        expectedVersion: current.version,
        lines: current.lines.map((line) =>
          lineInput(line, line.lineNo === 1 ? '3' : line.quantity),
        ),
      }),
    ).resolves.toMatchObject({ version: current.version + 1 });

    const [first] = await linesOf(quotationId, versionId);
    expect(first).toMatchObject({
      catalogItemId: itemId,
      description: 'Router',
      quantity: '3.0000',
    });
  });

  it('a save may not add a retired item the version did not have', async () => {
    const { quotationId, versionId } = await mixedDraft();
    const other = await seedItem({ name: 'Old switch', status: 'retired' });
    const current = await service.getVersion(quotationId, versionId);
    const error = await failure(
      service.updateDraft(quotationId, versionId, {
        expectedVersion: current.version,
        lines: [
          ...current.lines.map((line) => lineInput(line)),
          {
            catalogItemId: other.itemId,
            description: 'Old switch',
            uom: 'pcs',
            quantity: '1',
            unitPrice: '100.00',
            taxCodeId: f.taxCodeVat13Id,
          },
        ],
      }),
    );
    expect(error).toBeInstanceOf(ConflictException);
    expect(responseOf(error)).toMatchObject({
      code: 'catalog_item_retired',
      details: { lineNo: '3' },
    });
    const after = await service.getVersion(quotationId, versionId);
    expect(after.version).toBe(current.version);
    expect(after.lines).toHaveLength(2);
  });
});
