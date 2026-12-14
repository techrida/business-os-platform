import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { DEFAULT_ROLE_PERMISSIONS, type Permission } from '@bos/contracts';
import { glAccountLinks, glAccounts, glBooks } from '@bos/db';
import { HttpException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { CAN_KEY } from '../../../platform/authz/decorators';
import { AuditService } from '../../../platform/audit/audit.service';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { systemActor, withTx } from '../../../platform/db/tx';
import { createLoaderHarness, type LoaderHarness, type World } from '../loaders/test/harness';
import { GlStockValuationController } from './gl-stock-valuation.controller';
import { GlStockValuationService } from './gl-stock-valuation.service';
import type { StockValuationSource } from './stock-valuation.source';
import type { GlLinkOwnerRow } from '../../ledger/gl-link-owner.registry';
import { GlLinkOwnerRegistry } from '../../ledger/gl-link-owner.registry';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
}, 180_000);

afterAll(async () => {
  await h?.stop();
});

function apiFor(w: World, categories?: readonly GlLinkOwnerRow[]) {
  const linkOwners = new GlLinkOwnerRegistry();
  if (categories !== undefined) {
    linkOwners.register({ ownerType: 'catalog_category', listRows: async () => [...categories] });
  }
  const service = new GlStockValuationService(
    h.db,
    new TenantRunner(h.db),
    new AuditService(h.db),
    linkOwners,
  );
  const caller = { current: () => ({ scope: w.scope, actor: w.user }) };
  return { service, controller: new GlStockValuationController(service, caller as never) };
}

function source(): StockValuationSource {
  return {
    activate: vi.fn().mockResolvedValue({ adjustmentId: '00000000-0000-4000-8000-000000000301' }),
    stockBillLineIds: vi.fn().mockResolvedValue([]),
  };
}

async function linkInventory(w: World, ownerId: string, code: string): Promise<void> {
  await withTx(h.db, w.scope, systemActor('stock-valuation-test'), async (tx) => {
    const [account] = await tx
      .insert(glAccounts)
      .values({
        ...w.scope,
        code,
        name: code,
        type: 'asset',
        normalSide: 'debit',
        effectiveFrom: '2000-01-01',
      })
      .returning({ id: glAccounts.id });
    await tx.insert(glAccountLinks).values({
      ...w.scope,
      ownerType: 'catalog_category',
      ownerId,
      purpose: 'inventory',
      glAccountId: account!.id,
    });
  });
}

async function httpErrorOf(run: () => Promise<unknown>): Promise<HttpException> {
  try {
    await run();
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

describe('stock valuation routes', () => {
  it('S1 reads an empty start date and not available without a source', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const { controller } = apiFor(w);

    await expect(controller.get()).resolves.toEqual({
      startDate: null,
      available: false,
      categoriesMissingLinks: [],
      version: 1,
    });
  });

  it('S2 start answers not available without a source', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const { controller } = apiFor(w);

    const error = await httpErrorOf(() =>
      controller.start(randomUUID(), { expectedVersion: 1, startDate: '2026-11-01' }),
    );
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'stock_valuation_not_available' });
  });

  it('S3 start lists categories without an inventory link', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const rows: GlLinkOwnerRow[] = [
      { ownerId: '00000000-0000-4000-8000-000000000311', label: 'C1 Cables', active: true },
      { ownerId: '00000000-0000-4000-8000-000000000312', label: 'C2 Pipes', active: true },
      { ownerId: '00000000-0000-4000-8000-000000000313', label: 'C3 Old', active: false },
    ];
    const { service, controller } = apiFor(w, rows);
    service.registerSource(source());
    await linkInventory(w, rows[0]!.ownerId, 'INV-C1');

    await expect(controller.get()).resolves.toMatchObject({
      categoriesMissingLinks: [{ ownerId: rows[1]!.ownerId, label: 'C2 Pipes' }],
    });
    const error = await httpErrorOf(() =>
      controller.start(randomUUID(), { expectedVersion: 1, startDate: '2026-11-01' }),
    );
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({
      code: 'stock_valuation_links_missing',
      details: { categories: 'C2 Pipes' },
    });
  });

  it('S4 start sets the date once, calls the source and audits', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const categories: GlLinkOwnerRow[] = [
      { ownerId: '00000000-0000-4000-8000-000000000321', label: 'C1 Cables', active: true },
      { ownerId: '00000000-0000-4000-8000-000000000322', label: 'C2 Pipes', active: true },
    ];
    const { service, controller } = apiFor(w, categories);
    const registered = source();
    service.registerSource(registered);
    await linkInventory(w, categories[0]!.ownerId, 'INV-S4-1');
    await linkInventory(w, categories[1]!.ownerId, 'INV-S4-2');

    const result = await controller.start(randomUUID(), {
      expectedVersion: 1,
      startDate: '2026-11-01',
    });
    expect(result).toMatchObject({ startDate: '2026-11-01', version: 2, available: true });
    expect(registered.activate).toHaveBeenCalledOnce();
    expect(registered.activate).toHaveBeenCalledWith(
      expect.anything(),
      w.scope,
      w.user,
      '2026-11-01',
    );
    const audit = await h.ownerPool.query<{ action: string; after: { adjustmentId: string } }>(
      `SELECT action, after FROM audit.audit_events
        WHERE tenant_id = $1 AND organization_id = $2
          AND action = 'gl.books.stock_valuation_started' AND entity_id = $3`,
      [w.scope.tenantId, w.scope.organizationId, w.scope.organizationId],
    );
    expect(audit.rows).toEqual([
      {
        action: 'gl.books.stock_valuation_started',
        after: expect.objectContaining({ adjustmentId: '00000000-0000-4000-8000-000000000301' }),
      },
    ]);
  });

  it('S5 a second start is refused', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const categories: GlLinkOwnerRow[] = [
      { ownerId: '00000000-0000-4000-8000-000000000331', label: 'C1 Cables', active: true },
    ];
    const { service, controller } = apiFor(w, categories);
    const registered = source();
    service.registerSource(registered);
    await linkInventory(w, categories[0]!.ownerId, 'INV-S5');
    const first = await controller.start(randomUUID(), {
      expectedVersion: 1,
      startDate: '2026-11-01',
    });

    const error = await httpErrorOf(() =>
      controller.start(randomUUID(), { expectedVersion: first.version, startDate: '2026-11-01' }),
    );
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'stock_valuation_already_started' });
    expect(registered.activate).toHaveBeenCalledOnce();
  });

  it('S6 a stale version is refused', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    await withTx(h.db, w.scope, systemActor('stock-valuation-test'), async (tx) => {
      await tx
        .update(glBooks)
        .set({ version: 2 })
        .where(and(eq(glBooks.tenantId, w.scope.tenantId), eq(glBooks.organizationId, w.scope.organizationId)));
    });
    const { controller } = apiFor(w);

    const error = await httpErrorOf(() =>
      controller.start(randomUUID(), { expectedVersion: 1, startDate: '2026-11-01' }),
    );
    expect(error.getStatus()).toBe(409);
    expect(error.getResponse()).toMatchObject({ code: 'conflict' });
  });

  it('S7 the same idempotency key replays without a second activation', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);
    const categories: GlLinkOwnerRow[] = [
      { ownerId: '00000000-0000-4000-8000-000000000341', label: 'C1 Cables', active: true },
    ];
    const { service, controller } = apiFor(w, categories);
    const registered = source();
    service.registerSource(registered);
    await linkInventory(w, categories[0]!.ownerId, 'INV-S7');
    const key = randomUUID();
    const body = { expectedVersion: 1, startDate: '2026-11-01' };

    const first = await controller.start(key, body);
    const replay = await controller.start(key, body);
    expect(replay).toEqual(first);
    expect(registered.activate).toHaveBeenCalledOnce();
  });

  it('S8 permissions', async () => {
    const getPermission = Reflect.getMetadata(CAN_KEY, GlStockValuationController.prototype.get) as
      | Permission
      | undefined;
    const startPermission = Reflect.getMetadata(
      CAN_KEY,
      GlStockValuationController.prototype.start,
    ) as Permission | undefined;
    expect(getPermission).toBe('gl.account.read');
    expect(startPermission).toBe('gl.books.manage');
    expect(DEFAULT_ROLE_PERMISSIONS.accountant[getPermission!]).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.accountant[startPermission!]).toBeUndefined();
    expect(DEFAULT_ROLE_PERMISSIONS.sales[getPermission!]).toBeUndefined();

    const w = await h.newWorld();
    const { controller } = apiFor(w);
    const error = await httpErrorOf(() =>
      controller.start(undefined, { expectedVersion: 1, startDate: '2026-11-01' }),
    );
    expect(error.getStatus()).toBe(400);
  });
});
