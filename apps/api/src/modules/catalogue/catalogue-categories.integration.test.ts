// Integration test of item categories on a real Postgres (P7 S20): create under a parent, refuse a loop and a used
// code, retire while keeping the items, count the items. Real: migrations, bos_app queries (row-level security),
// the service and AuditService. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/catalogue/catalogue-categories.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { CatalogueCaller } from './catalogue.caller';
import { CatalogueCategoriesService } from './catalogue-categories.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scopeA: TxScope;
let unitId = '';
let actingUserId = '';
let categories: CatalogueCategoriesService;

const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: actingUserId, correlationId: `test-${randomUUID()}` },
    principal: {
      userId: actingUserId,
      zitadelUserId: 'z-user-1',
      ...scopeA,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map([
        ['catalogue.read', 'all'],
        ['catalogue.write', 'all'],
      ]),
    } satisfies Principal,
  }),
} as unknown as CatalogueCaller;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId });
  actingUserId = userId;
  const units = await withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) =>
      await tx.execute<{ id: string }>(
        sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scopeA.tenantId}, 'pcs') RETURNING id`,
      ),
  );
  unitId = units.rows[0]!.id;

  categories = new CatalogueCategoriesService(db, caller, new AuditService(db));
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    `SELECT action FROM audit.audit_events WHERE entity_id = $1 AND action LIKE 'catalogue.%' ORDER BY action`,
    [entityId],
  );
  return rows.map((r) => r.action);
}

/** The status and `code` of a refused call. */
async function refusal(
  run: () => Promise<unknown>,
): Promise<{ status: number | undefined; code: string | undefined }> {
  try {
    await run();
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    return { status: e.getStatus?.(), code: e.getResponse?.().code };
  }
  throw new Error('expected a refusal');
}

describe('item categories', () => {
  it('creates a category under a parent, refuses a loop and a used code', async () => {
    const hw = await categories.create({ code: 'HW', name: 'Hardware' }, randomUUID());
    const lap = await categories.create(
      { code: 'LAP', name: 'Laptops', parentId: hw.id },
      randomUUID(),
    );
    expect(lap).toMatchObject({ parentId: hw.id, status: 'active', itemCount: 0, version: 1 });

    expect(
      await refusal(() =>
        categories.update(hw.id, { parentId: lap.id, expectedVersion: hw.version }, randomUUID()),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition' });
    // An id in capitals names the same row, so the loop is still refused.
    expect(
      await refusal(() =>
        categories.update(
          hw.id.toUpperCase(),
          { parentId: lap.id, expectedVersion: hw.version },
          randomUUID(),
        ),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition' });
    expect(
      await refusal(() => categories.create({ code: 'hw', name: 'Again' }, randomUUID())),
    ).toEqual({ status: 409, code: 'conflict' });

    expect([...(await auditActions(hw.id)), ...(await auditActions(lap.id))]).toEqual([
      'catalogue.category.created',
      'catalogue.category.created',
    ]);
  });

  it('retires a category, keeps its items, and counts them', async () => {
    const lap = await categories.create({ code: 'NB', name: 'Notebooks' }, randomUUID());
    await withTx(
      db,
      scopeA,
      systemActor('test'),
      async (tx) =>
        await tx.execute(
          sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id, category_id)
            VALUES (${scopeA.tenantId}, 'NB-01', 'Notebook', 'stock', ${unitId}, ${lap.id})`,
        ),
    );

    const retired = await categories.update(
      lap.id,
      { status: 'retired', expectedVersion: lap.version },
      randomUUID(),
    );
    expect(retired).toMatchObject({ status: 'retired', version: lap.version + 1, itemCount: 1 });
    expect(await auditActions(lap.id)).toEqual([
      'catalogue.category.created',
      'catalogue.category.retired',
    ]);

    const listed = await categories.list({});
    expect(listed.find((c) => c.id === lap.id)).toMatchObject({ status: 'retired', itemCount: 1 });
    const active = await categories.list({ status: ['active'] });
    expect(active.some((c) => c.id === lap.id)).toBe(false);
  });

  it('refuses a move it cannot prove loop-free within 50 parents', async () => {
    const root = await categories.create({ code: 'DEEP-00', name: 'Deep root' }, randomUUID());
    const deepest = await withTx(db, scopeA, systemActor('test'), async (tx) => {
      let parent = root.id;
      for (let n = 1; n <= 51; n += 1) {
        const inserted = await tx.execute<{ id: string }>(
          sql`INSERT INTO app.catalog_categories (tenant_id, code, name, parent_id)
              VALUES (${scopeA.tenantId}, ${`DEEP-${n}`}, ${`Deep ${n}`}, ${parent}) RETURNING id`,
        );
        parent = inserted.rows[0]!.id;
      }
      return parent;
    });
    expect(
      await refusal(() =>
        categories.update(
          root.id,
          { parentId: deepest, expectedVersion: root.version },
          randomUUID(),
        ),
      ),
    ).toEqual({ status: 409, code: 'invalid_transition' });

    // The edit form resends the unchanged parent; a rename of a deep category must still pass.
    const [deep] = (await categories.list({})).filter((c) => c.id === deepest);
    const renamed = await categories.update(
      deepest,
      { name: 'Deep renamed', parentId: deep!.parentId, expectedVersion: deep!.version },
      randomUUID(),
    );
    expect(renamed).toMatchObject({ name: 'Deep renamed', parentId: deep!.parentId });
  });
});
