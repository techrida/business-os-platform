// S33 count fixture composed from S32's real stock, documents, approval and adjustment set-up.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type CreateStockCountBody,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser } from '@bos/db';
import { sql } from 'drizzle-orm';

import type { Principal } from '../../../../platform/authz/principal';
import type { DbTransaction } from '../../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../../platform/db/tx';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { drizzleStockCountHeadLoader, StockCountOwnerPolicy } from '../stock-count-owner.policy';
import type { StockCountsCaller } from '../stock-counts.caller';
import { StockCountsService } from '../stock-counts.service';
import {
  closeStockAdjustmentsFixture,
  createStockAdjustmentsFixture,
  type StockAdjustmentsFixture,
} from '../../../inventory/adjustments/test/stock-adjustments.fixture';
import type { StockDocumentRef, StockPlace } from '../../../inventory/stock/stock-ledger.types';

export type StockCountFixturePerson =
  'accountant' | 'counter' | 'counter2' | 'finance' | 'management' | 'founder';

const ROLE_OF: Record<StockCountFixturePerson, RoleKey> = {
  accountant: 'accountant',
  counter: 'warehouse',
  counter2: 'warehouse',
  finance: 'finance',
  management: 'management',
  founder: 'founder',
};

const EXTRA_GRANTS = new Map<Permission, Scope>(
  Object.entries({
    'inventory.stock.read': 'all',
    'inventory.count.manage': 'all',
    'inventory.count.enter': 'all',
    'inventory.adjustment.request': 'all',
    'inventory.cost.read': 'all',
    'documents.read': 'all',
    'documents.upload': 'all',
    'approvals.requests.act': 'all',
    'approvals.requests.read': 'all',
  }) as [Permission, Scope][],
);

export interface StockCountsFixture {
  base: StockAdjustmentsFixture;
  service: StockCountsService;
  scopeA: TxScope;
  scopeB: TxScope;
  users: Record<StockCountFixturePerson, string>;
  warehouseId: string;
  main: StockPlace;
  quarantine: StockPlace;
  transit: StockPlace;
  items: StockAdjustmentsFixture['items'];
  as(person: StockCountFixturePerson): void;
  useScope(scope: TxScope): void;
  createBody(overrides?: Partial<CreateStockCountBody>): CreateStockCountBody;
  sheet(countId: string, status?: 'clean' | 'infected' | 'awaiting_content'): Promise<string>;
  moveSerial(serialNo: string, from: StockPlace, to: StockPlace): Promise<void>;
  run<T>(work: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T>;
  actor(): Actor;
  close(): Promise<void>;
}

export async function createStockCountsFixture(): Promise<StockCountsFixture> {
  const base = await createStockAdjustmentsFixture();
  const scopeA = base.scopeA;
  const scopeB = base.scopeB;
  const users: Record<StockCountFixturePerson, string> = {
    ...base.users,
    counter: (
      await createStaffUser(base.ownerPool, {
        tenantId: scopeA.tenantId,
        organizationId: scopeA.organizationId,
        idpOrgId: base.idpOrgId,
        roleKeys: ['warehouse'],
      })
    ).userId,
    counter2: (
      await createStaffUser(base.ownerPool, {
        tenantId: scopeA.tenantId,
        organizationId: scopeA.organizationId,
        idpOrgId: base.idpOrgId,
        roleKeys: ['warehouse'],
      })
    ).userId,
  };

  const location = async (code: string, kind: 'quarantine' | 'transit'): Promise<StockPlace> =>
    base.run(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${base.warehouseId},
                ${code + '-' + randomUUID().slice(0, 8)}, ${code}, ${kind})
        RETURNING id
      `);
      return { warehouseId: base.warehouseId, locationId: result.rows[0]!.id, batchId: null };
    }, scopeA);

  const quarantine = await location('QUARANTINE', 'quarantine');
  const transit = await location('TRANSIT', 'transit');
  const stockActor = base.actor();
  const date = base.date();
  const receive = async (
    itemId: string,
    quantity: string,
    valueNpr: string,
    serials?: { serialNo: string; costNpr: string }[],
  ) =>
    base.run(
      (tx) =>
        base.ledger.postIn(
          tx,
          scopeA,
          stockActor,
          {
            sourceType: 'receipt',
            sourceId: randomUUID(),
            occurredOn: date,
          } satisfies StockDocumentRef,
          [
            {
              sourceLineId: randomUUID(),
              movementType: 'receipt',
              itemId,
              place: base.main,
              quantity,
              valueNpr,
              ...(serials === undefined ? {} : { newSerials: serials }),
            },
          ],
        ),
      scopeA,
    );

  await receive(base.items.phn, '1', '500.00', [{ serialNo: 'P-3', costNpr: '500.00' }]);
  await receive(base.items.cab, '4', '400.00');
  await base.run(
    (tx) =>
      base.ledger.move(
        tx,
        scopeA,
        stockActor,
        { sourceType: 'stock_transfer', sourceId: randomUUID(), occurredOn: date },
        [
          {
            sourceLineId: randomUUID(),
            itemId: base.items.cab,
            from: base.main,
            to: transit,
            quantity: '4',
          },
        ],
      ),
    scopeA,
  );

  const current: { person: StockCountFixturePerson; scope: TxScope } = {
    person: 'accountant',
    scope: scopeA,
  };
  const principalNow = (): Principal => {
    const role = ROLE_OF[current.person];
    const grants = new Map<Permission, Scope>([
      ...(Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [Permission, Scope][]),
      ...EXTRA_GRANTS,
    ]);
    if (current.person === 'counter' || current.person === 'counter2') {
      grants.delete('inventory.cost.read');
      grants.delete('inventory.count.manage');
    }
    return {
      userId: users[current.person],
      zitadelUserId: `z-${users[current.person]}`,
      ...current.scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: base.idpOrgId,
      roles: [],
      departmentId: null,
      status: 'active',
      grants,
    };
  };
  const caller = {
    current: () => ({
      scope: current.scope,
      actor: {
        kind: 'user' as const,
        id: users[current.person],
        correlationId: 'stock-count-test:' + randomUUID(),
      },
      principal: principalNow(),
    }),
  } as unknown as StockCountsCaller;

  const service = new StockCountsService(
    base.db,
    caller,
    base.audit,
    new NumberingService(),
    base.settings,
    base.documents,
    base.service,
    () => new Date('2026-12-16T06:00:00.000Z'),
  );
  base.documents.registerOwner(new StockCountOwnerPolicy(drizzleStockCountHeadLoader(base.db)));
  base.service.registerDecidedHandler('count', (tx, scope, adjustment) =>
    service.onAdjustmentDecided(tx, scope, adjustment),
  );

  const as = (person: StockCountFixturePerson) => {
    current.person = person;
    base.as(person === 'counter' || person === 'counter2' ? 'accountant' : person);
  };
  const useScope = (scope: TxScope) => {
    current.scope = scope;
  };
  const actor = (): Actor => ({
    kind: 'user',
    id: users[current.person],
    correlationId: 'stock-count:' + randomUUID(),
  });
  const createBody = (overrides: Partial<CreateStockCountBody> = {}): CreateStockCountBody => ({
    warehouseId: base.warehouseId,
    scope: { kind: 'all' },
    blind: true,
    ...overrides,
  });
  const sheet = async (
    countId: string,
    status: 'clean' | 'infected' | 'awaiting_content' = 'clean',
  ) => {
    const documentId = randomUUID();
    await base.run(async (tx) => {
      await tx.execute(sql`
        INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${scopeA.tenantId}, ${scopeA.organizationId}, 'stock_count', ${countId})
      `);
      await tx.execute(sql`
        INSERT INTO app.document_versions
          (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key, status)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${documentId}, 1, 'count-sheet.pdf',
                'application/pdf', 128, ${randomUUID()}, ${status})
      `);
      await tx.execute(sql`
        UPDATE app.documents SET current_version_id =
          (SELECT id FROM app.document_versions WHERE document_id = ${documentId} ORDER BY version DESC LIMIT 1)
        WHERE id = ${documentId}
      `);
    }, scopeA);
    return documentId;
  };
  const moveSerial = async (serialNo: string, from: StockPlace, to: StockPlace) =>
    base.run(async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        SELECT id FROM app.stock_serials
        WHERE tenant_id = ${scopeA.tenantId} AND organization_id = ${scopeA.organizationId}
          AND item_id = ${base.items.phn} AND serial_no = ${serialNo} AND location_id = ${from.locationId}
      `);
      if (!rows.rows[0]) throw new Error(`Serial ${serialNo} was not in the expected location`);
      await base.ledger.move(
        tx,
        scopeA,
        stockActor,
        { sourceType: 'stock_transfer', sourceId: randomUUID(), occurredOn: date },
        [
          {
            sourceLineId: randomUUID(),
            itemId: base.items.phn,
            from,
            to,
            quantity: '1',
            serialIds: [rows.rows[0].id],
          },
        ],
      );
    }, scopeA);

  return {
    base,
    service,
    scopeA,
    scopeB,
    users,
    warehouseId: base.warehouseId,
    main: base.main,
    quarantine,
    transit,
    items: base.items,
    as,
    useScope,
    createBody,
    sheet,
    moveSerial,
    run: base.run,
    actor,
    close: () => closeStockAdjustmentsFixture(base),
  };
}
