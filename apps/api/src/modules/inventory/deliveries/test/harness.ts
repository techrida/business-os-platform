// Shared real-database test harness for the 5 delivery order integration test suites.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission, Scope } from '@bos/contracts';
import { createDb, documents, documentVersions, type DbHandle } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import {
  systemActor,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../../platform/db/tx';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { seedQuotationFixture as seedFixture } from '../testing/quotation-seed';
import type { QuotationFixture, QuotationFixtureDb } from '../testing/quotation-seed';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { SerialRegisterService } from '../../stock/serials/serial-register.service';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import type { StockPlace } from '../../stock/stock-ledger.types';
import type { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { DeliveryOrdersService } from '../delivery-orders.service';
import { insertConfirmedSalesOrder } from '../testing/delivery-order-fixture';

type GrantScope = Principal['grants'] extends ReadonlyMap<Permission, infer V> ? V : never;
export type MutableGrants = Map<Permission, GrantScope>;

export interface DeliveryHarnessOptions {
  grants?: Principal['grants'];
  categoryCode?: string;
  categoryName?: string;
  warehouseCode?: string;
  warehouseName?: string;
  mainCode?: string;
  mainName?: string;
}

export interface DeliveryScheduleLineInput {
  seq: number;
  trigger: 'advance' | 'delivery';
  percent: string;
  amount: string;
  status: string;
}

export interface DeliveryHarness {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: QuotationFixtureDb;
  f: QuotationFixture;
  scopeA: TxScope;
  scopeB: TxScope;
  current: { scope: TxScope; grants: MutableGrants };
  caller: DeliveryOrdersCaller;
  register: SerialRegisterService;
  ledger: StockLedgerService;
  audit: AuditService;
  orders: DeliveryOrdersService;
  unitId: string;
  categoryId: string;
  warehouseId: string;
  mainId: string;
  mainPlace: StockPlace;
  today(): string;
  userActor(): Actor;
  run<T>(fn: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T>;
  insertId(query: ReturnType<typeof sql>, scope?: TxScope): Promise<string>;
  newItem(input: {
    code: string;
    name?: string;
    tracking?: 'none' | 'serial' | 'batch';
    itemType?: 'stock' | 'service';
    warrantyMonths?: number | null;
    categoryId?: string;
    unitId?: string;
  }): Promise<string>;
  seed(): { customerPartyId: string; opportunityId: string; taxCodeId: string };
  seedConfirmedOrder(
    lines: Parameters<typeof insertConfirmedSalesOrder>[3],
  ): Promise<{ salesOrderId: string; number: string; lineIds: string[] }>;
  receive(input: {
    itemId: string;
    quantity: string;
    valueNpr: string;
    place?: StockPlace | undefined;
    occurredOn?: string | undefined;
    newSerials?: { serialNo: string; costNpr: string }[] | undefined;
  }): Promise<Map<string, string>>;
  addManualRelease(salesOrderId: string): Promise<void>;
  addDeliverySchedule(salesOrderId: string, lines: DeliveryScheduleLineInput[]): Promise<void>;
  insertSignedNote(
    ownerId: string,
    status?: 'awaiting_content' | 'infected' | 'clean',
    createdBy?: string | null,
  ): Promise<string>;
  createProjectForOrder(salesOrderId: string, name?: string): Promise<string>;
  close(): Promise<void>;
}

const DEFAULT_GRANTS: Principal['grants'] = new Map<Permission, Scope>([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
  ['inventory.delivery.dispatch', 'all'],
  ['inventory.delivery.acknowledge', 'all'],
  ['inventory.cost.read', 'all'],
]);

export async function createDeliveryHarness(
  options: DeliveryHarnessOptions = {},
): Promise<DeliveryHarness> {
  const testDb = await createTestDatabase();
  const appHandle = createDb(testDb.appNoRlsUrl, { max: 8 });
  const ownerHandle = createDb(testDb.ownerUrl, { max: 2 });
  const appPool = appHandle.pool;
  const ownerPool = ownerHandle.pool;
  const db = appHandle.db as unknown as QuotationFixtureDb;
  const f = await seedFixture(db);
  const scopeA: TxScope = { tenantId: f.tenantId, organizationId: f.entityId };
  const scopeB: TxScope = { tenantId: f.tenantId, organizationId: f.otherEntityId };

  const current: { scope: TxScope; grants: MutableGrants } = {
    scope: scopeA,
    grants: new Map(options.grants ?? DEFAULT_GRANTS),
  };
  const userActor = (): Actor => ({
    kind: 'user',
    id: f.ownerUserId,
    correlationId: `test-${randomUUID()}`,
  });
  const caller = {
    current: () => ({
      scope: current.scope,
      actor: userActor(),
      principal: {
        userId: f.ownerUserId,
        zitadelUserId: 'z-user-1',
        ...current.scope,
        orgKind: 'staff' as const,
        partyId: null,
        idpOrgId: 'unused',
        roles: [],
        departmentId: null,
        status: 'active' as const,
        grants: current.grants,
      } satisfies Principal,
    }),
  } as unknown as DeliveryOrdersCaller;

  const runAs = <T>(
    actor: Actor,
    fn: (tx: DbTransaction) => Promise<T>,
    scope: TxScope = scopeA,
  ): Promise<T> => withTx(db, scope, actor, fn);

  const run = <T>(fn: (tx: DbTransaction) => Promise<T>, scope: TxScope = scopeA): Promise<T> =>
    runAs(userActor(), fn, scope);

  const insertId = async (
    query: ReturnType<typeof sql>,
    scope: TxScope = scopeA,
  ): Promise<string> =>
    runAs(
      systemActor('test'),
      async (tx) => {
        const result = await tx.execute<{ id: string }>(query);
        return result.rows[0]?.id ?? '';
      },
      scope,
    );

  const unitId = await insertId(
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'pcs'`,
  );
  const categoryId = await insertId(
    sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
        VALUES (${scopeA.tenantId}, ${options.categoryCode ?? 'HW'}, ${options.categoryName ?? 'Hardware'}) RETURNING id`,
  );
  const warehouseId = await insertId(
    sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${options.warehouseCode ?? 'W1'}, ${options.warehouseName ?? options.warehouseCode ?? 'W1'}, true) RETURNING id`,
  );
  const mainId = await insertId(
    sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId}, ${options.mainCode ?? 'MAIN'}, ${options.mainName ?? options.mainCode ?? 'MAIN'}, 'storage') RETURNING id`,
  );
  const mainPlace: StockPlace = { warehouseId, locationId: mainId, batchId: null };

  const register = new SerialRegisterService();
  const ledger = new StockLedgerService(register);
  const audit = new AuditService(db);
  const orders = new DeliveryOrdersService(db, caller, ledger, new NumberingService(), audit);
  const today = () => kathmanduDay(new Date());

  const seed = () => ({
    customerPartyId: f.customerPartyId,
    opportunityId: f.opportunityId,
    taxCodeId: f.taxCodeVat13Id,
  });

  const seedConfirmedOrder: DeliveryHarness['seedConfirmedOrder'] = (lines) =>
    run((tx) => insertConfirmedSalesOrder(tx, scopeA, seed(), lines));

  const newItem: DeliveryHarness['newItem'] = (input) => {
    const code = `${input.code}-${randomUUID().slice(0, 8)}`;
    return insertId(
      sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id, warranty_months)
          VALUES (${scopeA.tenantId}, ${code}, ${input.name ?? code}, ${input.itemType ?? 'stock'},
                  ${input.tracking ?? 'none'}, ${input.unitId ?? unitId}, ${input.categoryId ?? categoryId},
                  ${input.warrantyMonths ?? null}) RETURNING id`,
    );
  };

  const receive: DeliveryHarness['receive'] = async ({
    itemId,
    quantity,
    valueNpr,
    place = mainPlace,
    occurredOn = today(),
    newSerials,
  }) => {
    const [posted] = await run((tx) =>
      ledger.postIn(
        tx,
        scopeA,
        userActor(),
        { sourceType: 'receipt', sourceId: randomUUID(), occurredOn },
        [
          {
            sourceLineId: randomUUID(),
            movementType: 'receipt',
            itemId,
            place,
            quantity,
            valueNpr,
            ...(newSerials ? { newSerials } : {}),
          },
        ],
      ),
    );
    return new Map((posted?.serials ?? []).map((s) => [s.serialNo, s.serialId]));
  };

  const addManualRelease = async (salesOrderId: string) => {
    await run((tx) =>
      tx.execute(sql`INSERT INTO app.sales_order_delivery_releases
        (tenant_id, organization_id, sales_order_id, released_by_user_id, reason, order_amount_npr, threshold_npr)
        SELECT tenant_id, organization_id, id, ${f.ownerUserId}, 'Test release', amount_npr, 1000000
          FROM app.sales_orders WHERE id = ${salesOrderId}`),
    );
  };

  const addDeliverySchedule = async (salesOrderId: string, lines: DeliveryScheduleLineInput[]) => {
    await run(async (tx) => {
      for (const line of lines) {
        await tx.execute(sql`INSERT INTO app.billing_schedule_lines
          (tenant_id, organization_id, sales_order_id, seq, label, trigger, percent, amount, amount_npr, status)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${salesOrderId}, ${line.seq},
            ${line.trigger === 'advance' ? 'Advance' : 'On delivery'}, ${line.trigger}, ${line.percent},
            ${line.amount}, ${line.amount}, ${line.status})`);
      }
    });
  };

  const insertSignedNote = async (
    ownerId: string,
    status: 'awaiting_content' | 'infected' | 'clean' = 'clean',
    createdBy: string | null = f.ownerUserId,
  ) => {
    const id = randomUUID();
    await run(async (tx) => {
      await tx.insert(documents).values({
        id,
        tenantId: scopeA.tenantId,
        organizationId: scopeA.organizationId,
        ownerType: 'delivery_order',
        ownerId,
        createdBy,
      });
      await tx.insert(documentVersions).values({
        tenantId: scopeA.tenantId,
        organizationId: scopeA.organizationId,
        documentId: id,
        version: 1,
        filename: 'signed.pdf',
        declaredMime: 'application/pdf',
        detectedMime: 'application/pdf',
        sizeBytes: 256,
        storageKey: `${scopeA.tenantId}/${id}`,
        status,
        uploadedBy: createdBy,
      });
    });
    return id;
  };

  const createProjectForOrder = (salesOrderId: string, name = 'Delivery project') =>
    insertId(sql`INSERT INTO app.projects
      (tenant_id, organization_id, code, name, origin, type, customer_party_id, sales_order_id,
       project_manager_user_id, manual_reason)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`P-${randomUUID().slice(0, 8)}`},
        ${name}, 'manual', 'hardware', ${f.customerPartyId}, ${salesOrderId},
        ${f.ownerUserId}, ${`${name} integration`}) RETURNING id`);

  const close = async () => {
    await appPool.end();
    await ownerPool.end();
    await testDb.drop();
  };

  return {
    testDb,
    appPool,
    ownerPool,
    db,
    f,
    scopeA,
    scopeB,
    current,
    caller,
    register,
    ledger,
    audit,
    orders,
    unitId,
    categoryId,
    warehouseId,
    mainId,
    mainPlace,
    today,
    userActor,
    run,
    insertId,
    newItem,
    seed,
    seedConfirmedOrder,
    receive,
    addManualRelease,
    addDeliverySchedule,
    insertSignedNote,
    createProjectForOrder,
    close,
  };
}
