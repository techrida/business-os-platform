// A warehouse or location that holds stock cannot be retired (P7 unit S22, hand-off of S21). Real: migrations,
// bos_app queries, WarehousesService, AuditService and the stock ledger service. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/inventory/warehouses/warehouses-stock.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db } from '../../../platform/db/db.module';
import { type Actor, systemActor, type TxScope, withTx } from '../../../platform/db/tx';
import { kathmanduDay } from '../../quotations/reference/reference.types';
import { NoopSerialRegisterAdapter } from '../ports/noop-serial-register.adapter';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { WarehousesService } from './warehouses.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let scope: TxScope;
let userId = '';
let service: WarehousesService;
const ledger = new StockLedgerService(new NoopSerialRegisterAdapter());

const actor = (): Actor => ({ kind: 'user', id: userId, correlationId: `test-${randomUUID()}` });
const caller = {
  current: () => ({
    scope,
    actor: actor(),
    principal: {
      userId,
      zitadelUserId: 'z-user-1',
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active',
      grants: new Map([
        ['inventory.stock.read', 'all'],
        ['inventory.warehouse.manage', 'all'],
      ]),
    } satisfies Principal,
  }),
};

async function refusal(
  work: () => Promise<unknown>,
): Promise<{ status: number; code?: string | undefined; message?: string | undefined }> {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const body = error.getResponse() as { code?: string; message?: string };
    return { status: error.getStatus(), code: body.code, message: body.message };
  }
  throw new Error('expected a refusal');
}

async function insertId(query: ReturnType<typeof sql>): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const result = await tx.execute<{ id: string }>(query);
    return result.rows[0]?.id ?? '';
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  ({ userId } = await createStaffUser(appPool, { ...scope, idpOrgId: tenant.idpOrgId }));
  service = new WarehousesService(db, caller, new AuditService(db));
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('retiring with stock on hand', () => {
  it('refuses to retire a warehouse or location that holds stock', async () => {
    await service.create({ code: 'WH1', name: 'One' }, randomUUID());
    const wh2 = await service.create({ code: 'WH2', name: 'Two' }, randomUUID());
    const s1 = await service.createLocation(wh2.id, { code: 'S1', name: 'S1' }, randomUUID());
    const unitId = await insertId(
      sql`INSERT INTO app.sales_units (tenant_id, code) VALUES (${scope.tenantId}, 'pcs') RETURNING id`,
    );
    const categoryId = await insertId(
      sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
          VALUES (${scope.tenantId}, 'HW', 'Hardware') RETURNING id`,
    );
    const itemId = await insertId(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, unit_id, category_id)
          VALUES (${scope.tenantId}, 'CAB', 'Cable', 'stock', ${unitId}, ${categoryId}) RETURNING id`,
    );
    const place = { warehouseId: wh2.id, locationId: s1.id, batchId: null };
    const ref = (sourceType: 'receipt' | 'stock_issue') => ({
      sourceType,
      sourceId: randomUUID(),
      occurredOn: kathmanduDay(new Date()),
    });
    await withTx(db, scope, actor(), (tx) =>
      ledger.postIn(tx, scope, actor(), ref('receipt'), [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId,
          place,
          quantity: '1',
          valueNpr: '10.00',
        },
      ]),
    );

    expect(
      await refusal(() => service.retire(wh2.id, { expectedVersion: wh2.version }, randomUUID())),
    ).toEqual({
      status: 409,
      code: 'invalid_transition',
      message: 'This warehouse still holds stock',
    });
    expect(
      await refusal(() =>
        service.updateLocation(
          wh2.id,
          s1.id,
          { status: 'retired', expectedVersion: s1.version },
          randomUUID(),
        ),
      ),
    ).toEqual({
      status: 409,
      code: 'invalid_transition',
      message: 'This location still holds stock',
    });

    await withTx(db, scope, actor(), (tx) =>
      ledger.postOut(tx, scope, actor(), ref('stock_issue'), [
        { sourceLineId: randomUUID(), movementType: 'issue', itemId, place, quantity: '1' },
      ]),
    );
    const location = await service.updateLocation(
      wh2.id,
      s1.id,
      { status: 'retired', expectedVersion: s1.version },
      randomUUID(),
    );
    expect(location.status).toBe('retired');
    const retired = await service.retire(wh2.id, { expectedVersion: wh2.version }, randomUUID());
    expect(retired.status).toBe('retired');
  });
});
