// Real database fixture for the stock issue service integration tests. Values and references are created per build.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  createCostCenter,
  createDb,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import type { CreateStockIssueBody, PostingEventV2 } from '@bos/contracts';
import { sql } from 'drizzle-orm';

import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../../platform/db/tx';
import { AuditService } from '../../../../platform/audit/audit.service';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { StockIssuesService } from '../stock-issues.service';
import { SerialRegisterService } from '../../stock/serials/serial-register.service';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import type { StockDocumentRef, StockInLine, StockPlace } from '../../stock/stock-ledger.types';
import type { StockPostingPort } from '../../ports/stock-posting.port';
import { kathmanduDay } from '../../../quotations/reference/reference.types';
import { createProjectsFixture } from '../../../projects/test/projects.fixture';

interface PostingRecorder extends StockPostingPort {
  events: PostingEventV2[];
  failWith: Error | null;
}

export interface StockIssuesTestKit {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  service: StockIssuesService;
  ledger: StockLedgerService;
  posting: PostingRecorder;
  current: { scope: TxScope; grants: Principal['grants'] };
  scopeA: TxScope;
  scopeB: TxScope;
  userId: string;
  departmentId: string;
  retiredDepartmentId: string;
  costCenterId: string;
  inactiveCostCenterId: string;
  warehouseId: string;
  main: StockPlace;
  quarantine: StockPlace;
  otherEntity: StockPlace;
  activeProjectId: string;
  completedProjectId: string;
  draftProjectId: string;
  otherEntityProjectId: string;
  createItem(input?: {
    tracking?: 'none' | 'serial' | 'batch';
    itemType?: 'stock' | 'service';
  }): Promise<string>;
  createProject(scope: TxScope, status?: 'draft' | 'planned'): Promise<string>;
  issueBody(overrides?: Partial<CreateStockIssueBody>): CreateStockIssueBody;
  receive(input: {
    itemId: string;
    quantity: string;
    valueNpr: string;
    place?: StockPlace;
    serials?: { serialNo: string; costNpr: string }[];
  }): Promise<void>;
  run<T>(work: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T>;
  actor(): Actor;
  date(): string;
}

export async function createStockIssuesTestKit(): Promise<StockIssuesTestKit> {
  const testDb = await createTestDatabase();
  const appHandle = createDb(testDb.appUrl, { max: 8 });
  const ownerHandle = createDb(testDb.ownerUrl, { max: 2 });
  const appPool = appHandle.pool;
  const ownerPool = ownerHandle.pool;
  const db = appHandle.db as unknown as Db;
  const tenant = await createTenantWithEntity(appPool);
  const scopeA = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId });
  const scopeB = { tenantId: tenant.tenantId, organizationId: randomUUID() };
  await withTx(db, scopeA, systemActor('stock-issue-fixture'), async (tx) => {
    await tx.execute(sql`
      INSERT INTO app.organizations (id, tenant_id, organization_id, code, name, legal_name, is_default)
      VALUES (${scopeB.organizationId}, ${scopeB.tenantId}, ${scopeB.organizationId},
              ${'E-' + randomUUID().slice(0, 8)}, 'Other entity', 'Other entity', false)
    `);
    await tx.execute(sql`
      INSERT INTO app.sales_units (tenant_id, code)
      VALUES (${scopeA.tenantId}, 'pcs') ON CONFLICT DO NOTHING
    `);
  });
  const { departmentId } = await createDepartment(appPool, {
    ...scopeA,
    name: 'Operations ' + randomUUID().slice(0, 8),
  });
  const { departmentId: retiredDepartmentId } = await createDepartment(appPool, {
    ...scopeA,
    name: 'Retired ' + randomUUID().slice(0, 8),
  });
  await withTx(db, scopeA, systemActor('stock-issue-fixture'), (tx) =>
    tx.execute(
      sql`UPDATE app.departments SET status = 'retired', retired_at = now() WHERE id = ${retiredDepartmentId}`,
    ),
  );
  const { costCenterId } = await createCostCenter(appPool, {
    ...scopeA,
    code: 'CC-' + randomUUID().slice(0, 8),
    name: 'Active cost centre',
  });
  const { costCenterId: inactiveCostCenterId } = await createCostCenter(appPool, {
    ...scopeA,
    code: 'CC-' + randomUUID().slice(0, 8),
    name: 'Inactive cost centre',
    active: false,
  });
  const warehouseId = await withTx(db, scopeA, systemActor('stock-issue-fixture'), async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${'W-' + randomUUID().slice(0, 8)}, 'Issue warehouse', true)
      RETURNING id
    `);
    return result.rows[0]!.id;
  });
  const place = async (
    scope: TxScope,
    whId: string,
    code: string,
    kind: string,
  ): Promise<StockPlace> => {
    const locationId = await withTx(db, scope, systemActor('stock-issue-fixture'), async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${whId}, ${code + '-' + randomUUID().slice(0, 8)}, ${code}, ${kind})
        RETURNING id
      `);
      return result.rows[0]!.id;
    });
    return { warehouseId: whId, locationId, batchId: null };
  };
  const main = await place(scopeA, warehouseId, 'MAIN', 'storage');
  const quarantine = await place(scopeA, warehouseId, 'QUARANTINE', 'quarantine');
  const otherWarehouseId = await withTx(
    db,
    scopeB,
    systemActor('stock-issue-fixture'),
    async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
      VALUES (${scopeB.tenantId}, ${scopeB.organizationId}, ${'WB-' + randomUUID().slice(0, 8)}, 'Other warehouse')
      RETURNING id
    `);
      return result.rows[0]!.id;
    },
  );
  const otherEntity = await place(scopeB, otherWarehouseId, 'MAIN', 'storage');
  const createProject = async (scope: TxScope, status: 'draft' | 'planned' = 'planned') => {
    const projectId = randomUUID();
    await withTx(db, scope, systemActor('stock-issue-fixture'), (tx) =>
      tx.execute(sql`
        INSERT INTO app.projects (
          id, tenant_id, organization_id, code, name, status, origin, type,
          project_manager_user_id, manual_reason, created_by
        ) VALUES (
          ${projectId}, ${scope.tenantId}, ${scope.organizationId}, ${'P-' + randomUUID().slice(0, 8)},
          'Test project', 'draft', 'manual', 'service', ${userId}, 'Integration test project', ${userId}
        )
      `),
    );
    if (status === 'planned') {
      await withTx(db, scope, systemActor('stock-issue-fixture'), (tx) =>
        tx.execute(sql`UPDATE app.projects SET status = 'planned' WHERE id = ${projectId}`),
      );
    }
    return projectId;
  };
  const projects = await createProjectsFixture({ db, ownerPool }, tenant);
  const activeProjectId = (await projects.seedProject('active')).projectId;
  const completedProjectId = (await projects.seedProject('completed')).projectId;
  const draftProjectId = (await projects.seedProject('draft')).projectId;
  const otherEntityProjectId = await createProject(scopeB, 'planned');

  const current: { scope: TxScope; grants: Principal['grants'] } = {
    scope: scopeA,
    grants: new Map([
      ['inventory.stock.read', 'all'],
      ['inventory.stock.move', 'all'],
      ['inventory.cost.read', 'all'],
    ]),
  };
  const actor = (): Actor => ({
    kind: 'user',
    id: userId,
    correlationId: 'stock-issue:' + randomUUID(),
  });
  const caller = {
    current: () => ({
      scope: current.scope,
      actor: actor(),
      principal: {
        userId,
        zitadelUserId: 'stock-issue-test-user',
        ...current.scope,
        orgKind: 'staff' as const,
        partyId: null,
        idpOrgId: tenant.idpOrgId,
        roles: [],
        departmentId: null,
        status: 'active' as const,
        grants: current.grants,
      } satisfies Principal,
    }),
  } as unknown as ConstructorParameters<typeof StockIssuesService>[1];
  const ledger = new StockLedgerService(new SerialRegisterService());
  const posting: PostingRecorder = {
    events: [],
    failWith: null,
    post(_tx, _scope, _actor, event) {
      this.events.push(event);
      if (this.failWith) throw this.failWith;
      return Promise.resolve({ created: true, accountingDate: event.accountingDate });
    },
  };
  const service = new StockIssuesService(
    db,
    caller,
    ledger,
    posting,
    new NumberingService(),
    new AuditService(db),
  );
  const run = <T>(work: (tx: DbTransaction) => Promise<T>, scope = current.scope) =>
    withTx(db, scope, actor(), work);
  const createItem: StockIssuesTestKit['createItem'] = async ({
    tracking = 'none',
    itemType = 'stock',
  } = {}) => {
    const categoryId =
      itemType === 'stock'
        ? await run(async (tx) => {
            const result = await tx.execute<{ id: string }>(sql`
            INSERT INTO app.catalog_categories (tenant_id, code, name)
            VALUES (${scopeA.tenantId}, ${'CAT-' + randomUUID().slice(0, 8)}, 'Test category') RETURNING id
          `);
            return result.rows[0]!.id;
          }, scopeA)
        : null;
    const unitId = await run(async (tx) => {
      const result = await tx.execute<{ id: string }>(
        sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'pcs'`,
      );
      return result.rows[0]!.id;
    }, scopeA);
    return run(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${'ITEM-' + randomUUID().slice(0, 8)}, 'Issue test item', ${itemType}, ${tracking}, ${unitId}, ${categoryId})
        RETURNING id
      `);
      return result.rows[0]!.id;
    }, scopeA);
  };
  const issueBody = (overrides: Partial<CreateStockIssueBody> = {}): CreateStockIssueBody => ({
    purpose: 'internal_use',
    departmentId,
    warehouseId,
    lines: [],
    ...overrides,
  });
  const date = () => kathmanduDay(new Date());
  const receive: StockIssuesTestKit['receive'] = async ({
    itemId,
    quantity,
    valueNpr,
    place: destination = main,
    serials,
  }) => {
    const line: StockInLine = {
      sourceLineId: randomUUID(),
      movementType: 'receipt',
      itemId,
      place: destination,
      quantity,
      valueNpr,
      ...(serials ? { newSerials: serials } : {}),
    };
    await run(
      (tx) =>
        ledger.postIn(
          tx,
          scopeA,
          actor(),
          {
            sourceType: 'receipt',
            sourceId: randomUUID(),
            occurredOn: date(),
          } satisfies StockDocumentRef,
          [line],
        ),
      scopeA,
    );
  };

  return {
    testDb,
    appPool,
    ownerPool,
    db,
    service,
    ledger,
    posting,
    current,
    scopeA,
    scopeB,
    userId,
    departmentId,
    retiredDepartmentId,
    costCenterId,
    inactiveCostCenterId,
    warehouseId,
    main,
    quarantine,
    otherEntity,
    activeProjectId,
    completedProjectId,
    draftProjectId,
    otherEntityProjectId,
    createItem,
    createProject,
    issueBody,
    receive,
    run,
    actor,
    date,
  };
}

export async function closeStockIssuesTestKit(kit: StockIssuesTestKit): Promise<void> {
  await kit.appPool.end();
  await kit.ownerPool.end();
  await kit.testDb.drop();
}
