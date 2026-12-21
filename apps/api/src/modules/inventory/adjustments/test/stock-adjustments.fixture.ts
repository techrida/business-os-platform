// Real-database fixture for the stock adjustment service integration tests (P7 unit S32). One tenant with entity
// A, a second entity B, the four people the story names, stock fixtures posted through the real ledger, a real
// ApprovalsService with a role directory, a real DocumentsService, a real SettingsService and a recording posting
// port. Values and references are created per build.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  type ApprovalActionBody,
  type CreateStockAdjustmentBody,
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  createCostCenter,
  createDb,
  createDepartment,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { kathmanduDateString } from '@bos/locale';
import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';

import {
  asSecondPerson,
  SKIP_LIVE_PUBLISHER_CHECK,
} from '../../../../../test/support/second-person';
import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../platform/db/tx';
import type { ResourceRef } from '../../../../platform/authz/can';
import { AUDIT_PORT, AUTHZ_PORT } from '../../../../platform/documents/documents.ports';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { EventsService } from '../../../../platform/events/events.service';
import type { NotifyService } from '../../../../platform/notify/notify.service';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { SettingsService } from '../../../../platform/settings/settings.service';
import { ApprovalsAdminService } from '../../../approvals/admin.service';
import { ApprovalsService } from '../../../approvals/requests.service';
import { createRecordingPostingPort, type RecordingPostingPort } from '../../test/harness';
import { SerialRegisterService } from '../../stock/serials/serial-register.service';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import type { StockDocumentRef, StockInLine, StockPlace } from '../../stock/stock-ledger.types';
import type { StockAdjustmentsCaller } from '../stock-adjustments.caller';
import { StockAdjustmentsService } from '../stock-adjustments.service';
import {
  drizzleStockAdjustmentHeadLoader,
  StockAdjustmentOwnerPolicy,
} from '../stock-adjustment-owner.policy';
import { STOCK_ADJUSTMENT_WORKFLOW_SPEC } from '../stock-adjustment.rules';
import { StockAdjustmentSubject } from '../stock-adjustment.subject';

export type FixturePerson = 'accountant' | 'finance' | 'management' | 'founder';

const ROLE_OF: Record<FixturePerson, RoleKey> = {
  accountant: 'accountant',
  finance: 'finance',
  management: 'management',
  founder: 'founder',
};

const EXTRA_GRANTS = new Map<Permission, Scope>(
  Object.entries({
    'inventory.stock.read': 'all',
    'inventory.cost.read': 'all',
    'inventory.adjustment.request': 'all',
    'inventory.count.manage': 'all',
    'documents.read': 'all',
    'documents.upload': 'all',
    'approvals.requests.act': 'all',
    'approvals.requests.read': 'all',
  }) as [Permission, Scope][],
);

const grantsOf = (role: RoleKey): Map<Permission, Scope> =>
  new Map<Permission, Scope>([
    ...(Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [Permission, Scope][]),
    ...EXTRA_GRANTS,
  ]);

export interface SharedStockAdjustmentsDb {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
}

export interface StockAdjustmentsFixtureOptions {
  existingDb?: SharedStockAdjustmentsDb;
  grantsForRole?: (role: RoleKey) => Map<Permission, Scope>;
  seedInitialStock?: boolean;
}

export interface StockAdjustmentsFixture {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  caller: StockAdjustmentsCaller;
  scopeA: TxScope;
  scopeB: TxScope;
  idpOrgId: string;
  users: Record<FixturePerson, string>;
  approverRoles: Partial<Record<RoleKey, string[]>>;
  approvals: ApprovalsService;
  audit: AuditService;
  settings: SettingsService;
  numbering: NumberingService;
  documents: DocumentsService;
  service: StockAdjustmentsService;
  ledger: StockLedgerService;
  posting: RecordingPostingPort;
  warehouseId: string;
  main: StockPlace;
  warehouseBId: string;
  mainB: StockPlace;
  categoryId: string;
  expenseAccountId: string;
  items: { cab: string; phn: string; oil: string; sup: string };
  departmentId: string;
  taxCodeId: string;
  unitId: string;
  /** A confirmed legacy receipt of CAB with one receipt line per inner array of serial numbers. */
  seedLegacyReceipt(serialsPerLine: string[][]): Promise<void>;
  as(person: FixturePerson): void;
  setCaller(userId: string, role: RoleKey, grants?: Map<Permission, Scope>): void;
  /** Switches the caller's entity (the users stay the same). */
  useScope(scope: TxScope): void;
  setLimit(value: string | null): Promise<void>;
  createBody(overrides?: Partial<CreateStockAdjustmentBody>): CreateStockAdjustmentBody;
  /** A live document version of the given status (clean, infected, awaiting_content...) with this owner. */
  file(
    ownerId: string,
    status?: 'clean' | 'infected' | 'awaiting_content',
    options?: { ownerType?: string; filename?: string },
  ): Promise<string>;
  /** Acts on the adjustment's open request as the current person. */
  act(
    adjustmentId: string,
    action: ApprovalActionBody['action'],
    comment?: string,
  ): Promise<unknown>;
  run<T>(work: (tx: DbTransaction) => Promise<T>, scope?: TxScope): Promise<T>;
  actor(): Actor;
  date(): string;
}

export async function createStockAdjustmentsFixture(
  options: StockAdjustmentsFixtureOptions = {},
): Promise<StockAdjustmentsFixture> {
  const resolveGrants = options.grantsForRole ?? grantsOf;
  const ownedDb = options.existingDb === undefined;
  const testDb = ownedDb ? await createTestDatabase() : options.existingDb!.testDb;
  // appNoRlsUrl: the service tests call services outside a request context, when RLS has no tenant set.
  const appHandle = ownedDb ? createDb(testDb.appNoRlsUrl, { max: 8 }) : null;
  const ownerHandle = ownedDb ? createDb(testDb.ownerUrl, { max: 2 }) : null;
  const appPool = appHandle ? appHandle.pool : options.existingDb!.appPool;
  const ownerPool = ownerHandle ? ownerHandle.pool : options.existingDb!.ownerPool;
  const db = appHandle ? (appHandle.db as unknown as Db) : options.existingDb!.db;
  const tenant = await createTenantWithEntity(appPool);
  const scopeA: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const scopeB: TxScope = { tenantId: tenant.tenantId, organizationId: randomUUID() };

  const users = {} as Record<FixturePerson, string>;
  for (const person of Object.keys(ROLE_OF) as FixturePerson[]) {
    users[person] = (
      await createStaffUser(ownerPool, { ...tenant, roleKeys: [ROLE_OF[person]] })
    ).userId;
  }

  const current: {
    userId: string;
    role: RoleKey;
    grants: Map<Permission, Scope> | undefined;
    scope: TxScope;
  } = {
    userId: users.accountant,
    role: 'accountant',
    grants: undefined,
    scope: scopeA,
  };
  const currentGrants = () => current.grants ?? resolveGrants(current.role);
  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...current.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: tenant.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: currentGrants(),
  });
  const caller = {
    current: () => ({
      scope: current.scope,
      actor: {
        kind: 'user' as const,
        id: current.userId,
        correlationId: 'stock-adjustment-test',
      },
      principal: principalNow(),
    }),
  } as unknown as StockAdjustmentsCaller;
  const as = (person: FixturePerson) => {
    current.userId = users[person];
    current.role = ROLE_OF[person];
    current.grants = undefined;
  };
  const setCaller = (userId: string, role: RoleKey, grants?: Map<Permission, Scope>) => {
    current.userId = userId;
    current.role = role;
    current.grants = grants;
  };
  const useScope = (scope: TxScope) => {
    current.scope = scope;
  };

  const audit = new AuditService(db);
  const approverRoles: Partial<Record<RoleKey, string[]>> = {
    finance: [users.finance],
    management: [users.management],
  };
  const directory = {
    userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) =>
      Promise.resolve(approverRoles[role] ?? []),
    ),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };
  const approvalsCaller = {
    current: () => {
      const c = caller.current();
      const roles = (Object.keys(approverRoles) as RoleKey[]).filter((r) =>
        (approverRoles[r] ?? []).includes(current.userId),
      );
      return { ...c, principal: { ...c.principal, roles } };
    },
  };
  const approvalsNotify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const approvals = new ApprovalsService(
    db,
    audit,
    approvalsNotify,
    directory,
    approvalsCaller,
    () => new Date(),
  );
  const settings = new SettingsService(db);
  const numbering = new NumberingService();

  const authz = {
    assert(action: Permission, resource?: ResourceRef) {
      const scope = currentGrants().get(action);
      if (scope === undefined) {
        throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
      }
      if (resource !== undefined) {
        if (scope === 'own' && resource.ownerUserId !== current.userId) {
          throw new ForbiddenException({ code: 'forbidden', reason: 'not_owner' });
        }
        if (resource.sodUserIds?.includes(current.userId) === true) {
          throw new ForbiddenException({ code: 'forbidden', reason: 'separation_of_duties' });
        }
      }
    },
  };
  const nest = await Test.createTestingModule({
    providers: [
      DocumentsService,
      { provide: DB, useValue: db },
      { provide: AUTHZ_PORT, useValue: authz },
      { provide: AUDIT_PORT, useValue: audit },
    ],
  })
    .useMocker(() => ({}))
    .compile();
  const documents = nest.get(DocumentsService);
  documents.registerOwner(new StockAdjustmentOwnerPolicy(drizzleStockAdjustmentHeadLoader(db)));

  const notify = {
    notifyUser: vi.fn(() => Promise.resolve()),
    notifyRole: vi.fn(() => Promise.resolve()),
    nudge: vi.fn(() => Promise.resolve()),
  } as unknown as NotifyService;

  const posting = createRecordingPostingPort();
  const ledger = new StockLedgerService(new SerialRegisterService());
  const service = new StockAdjustmentsService(
    db,
    caller,
    audit,
    approvals,
    numbering,
    settings,
    documents,
    notify,
    ledger,
    posting,
    new EventsService(),
  );
  approvals.registerSubject(new StockAdjustmentSubject(service));

  const run = <T>(work: (tx: DbTransaction) => Promise<T>, scope: TxScope = scopeA) =>
    withTx(db, scope, systemActor('stock-adjustment-fixture'), work);
  const actor = (): Actor => ({
    kind: 'user',
    id: current.userId,
    correlationId: 'stock-adjustment:' + randomUUID(),
  });
  const date = () => kathmanduDateString(new Date());

  // Entity B, so a test can submit where no workflow is published.
  await run(async (tx) => {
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

  const warehouseId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${'W-' + randomUUID().slice(0, 8)}, 'Adjustment warehouse', true)
      RETURNING id
    `);
    return result.rows[0]!.id;
  });
  const main: StockPlace = await run(async (tx) => {
    const locationId = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${warehouseId},
              ${'MAIN-' + randomUUID().slice(0, 8)}, 'Main', 'storage')
      RETURNING id
    `);
    return { warehouseId, locationId: locationId.rows[0]!.id, batchId: null };
  });

  const warehouseBId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
      VALUES (${scopeB.tenantId}, ${scopeB.organizationId}, ${'WB-' + randomUUID().slice(0, 8)}, 'Other warehouse')
      RETURNING id
    `);
    return result.rows[0]!.id;
  }, scopeB);
  const mainB: StockPlace = await run(async (tx) => {
    const locationId = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
      VALUES (${scopeB.tenantId}, ${scopeB.organizationId}, ${warehouseBId},
              ${'MAIN-' + randomUUID().slice(0, 8)}, 'Main', 'storage')
      RETURNING id
    `);
    return { warehouseId: warehouseBId, locationId: locationId.rows[0]!.id, batchId: null };
  }, scopeB);

  const categoryId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.catalog_categories (tenant_id, code, name)
      VALUES (${scopeA.tenantId}, ${'HW-' + randomUUID().slice(0, 8)}, 'Hardware') RETURNING id
    `);
    return result.rows[0]!.id;
  });
  const unitId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(
      sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scopeA.tenantId} AND code = 'pcs'`,
    );
    return result.rows[0]!.id;
  });
  const item = (
    code: string,
    tracking: 'none' | 'serial' | 'batch',
    itemType: 'stock' | 'service',
  ) =>
    run(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
        VALUES (${scopeA.tenantId}, ${code + '-' + randomUUID().slice(0, 8)},
                ${code + ' item'}, ${itemType}, ${tracking}, ${unitId},
                ${itemType === 'stock' ? categoryId : null})
        RETURNING id
      `);
      return result.rows[0]!.id;
    });
  const items = {
    cab: await item('CAB', 'none', 'stock'),
    phn: await item('PHN', 'serial', 'stock'),
    oil: await item('OIL', 'batch', 'stock'),
    sup: await item('SUP', 'none', 'service'),
  };
  const departmentId = (await createDepartment(appPool, { ...scopeA })).departmentId;
  const costCenterId = (
    await createCostCenter(appPool, {
      ...scopeA,
      code: 'CC-' + randomUUID().slice(0, 8),
      name: 'Adjustments',
    })
  ).costCenterId;
  const party = await createParty(appPool, { tenantId: scopeA.tenantId, kind: 'vendor' });
  const vendorId = party.partyId;
  await run(async (tx) => {
    const pan = randomUUID().replaceAll(/\D/g, '').padEnd(9, '7').slice(0, 9);
    await tx.execute(sql`
      UPDATE app.parties SET legal_name = 'Legacy Supplies', pan_vat_no = ${pan}
      WHERE tenant_id = ${scopeA.tenantId} AND id = ${vendorId}
    `);
    await tx.execute(sql`
      INSERT INTO app.vendors (id, tenant_id, created_by)
      VALUES (${vendorId}, ${scopeA.tenantId}, ${users.accountant})
    `);
    await tx.execute(sql`
      INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, default_currency)
      VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${vendorId}, 'NPR')
    `);
  });
  const taxCodeId = await run(async (tx) => {
    const result = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
      VALUES (${scopeA.tenantId}, ${'VAT-' + randomUUID().slice(0, 8)}, 'VAT 13%', 'vat', 1300, true, '2024-01-01')
      RETURNING id
    `);
    return result.rows[0]!.id;
  });
  const expenseAccountId = (
    await createExpenseAccount(appPool, { ...scopeA, name: 'Opening expense' })
  ).id;

  const receive = async (input: {
    itemId: string;
    quantity: string;
    valueNpr: string;
    serials?: { serialNo: string; costNpr: string }[];
  }) => {
    const line: StockInLine = {
      sourceLineId: randomUUID(),
      movementType: 'receipt',
      itemId: input.itemId,
      place: main,
      quantity: input.quantity,
      valueNpr: input.valueNpr,
      ...(input.serials === undefined ? {} : { newSerials: input.serials }),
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
  if (options.seedInitialStock !== false) {
    await receive({ itemId: items.cab, quantity: '10', valueNpr: '1000.00' });
    await receive({
      itemId: items.phn,
      quantity: '2',
      valueNpr: '1000.00',
      serials: [
        { serialNo: 'P-1', costNpr: '500.00' },
        { serialNo: 'P-2', costNpr: '500.00' },
      ],
    });
  }

  const seedLegacyReceipt = async (serialsPerLine: string[][]) => {
    await run(async (tx) => {
      const pr = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.purchase_requests
          (tenant_id, organization_id, number, request_type, department_id, requester_user_id, cost_center_id,
           justification, required_by, budget_code, currency)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${'PR-' + randomUUID()}, 'goods',
                ${departmentId}, ${users.accountant}, ${costCenterId}, 'Legacy stock', '2026-12-31', 'LEGACY', 'NPR')
        RETURNING id
      `);
      const prId = pr.rows[0]!.id;
      const po = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.purchase_orders
          (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_request_id, vendor_id, currency,
           status, payment_terms_days, approved_total, fx_rate, approved_total_npr, approved_band,
           current_version, issued_at, issued_by, created_by)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${'PO-' + randomUUID()}, 1, '2082/83',
                ${prId}, ${vendorId}, 'NPR', 'issued', 30, 0, 1, 0, 'base', 1, now(),
                ${users.accountant}, ${users.accountant})
        RETURNING id
      `);
      const poId = po.rows[0]!.id;
      const receipt = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.receipts
          (tenant_id, organization_id, number, number_seq, fiscal_year, purchase_order_id, kind, received_at,
           status, created_by, confirmed_by, confirmed_at)
        VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${'GRN-' + randomUUID()}, 1, '2082/83',
                ${poId}, 'goods', '2026-12-01', 'confirmed', ${users.accountant},
                ${users.accountant}, now())
        RETURNING id
      `);
      const receiptId = receipt.rows[0]!.id;
      for (const [index, serials] of serialsPerLine.entries()) {
        const poLine = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.purchase_order_lines
            (tenant_id, organization_id, purchase_order_id, purchase_request_id, line_no, kind, description, uom,
             ordered_quantity, unit_price, tax_code_id, gross, tax_amount, line_total, item_id, requires_serials)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${poId}, ${prId}, ${index + 1}, 'goods',
                  ${'Legacy line ' + (index + 1)}, 'pcs', ${String(serials.length)}, 10, ${taxCodeId},
                  ${String(serials.length * 10)}, 0, ${String(serials.length * 10)}, ${items.cab}, true)
          RETURNING id
        `);
        const poLineId = poLine.rows[0]!.id;
        const receiptLine = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.receipt_lines
            (tenant_id, organization_id, receipt_id, purchase_order_id, po_line_id, line_no, quantity)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${receiptId}, ${poId}, ${poLineId},
                  ${index + 1}, ${String(serials.length)})
          RETURNING id
        `);
        for (const serialNo of serials) {
          await tx.execute(sql`
            INSERT INTO app.receipt_serials (tenant_id, organization_id, receipt_line_id, serial_no)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${receiptLine.rows[0]!.id}, ${serialNo})
          `);
        }
      }
    });
  };

  const publishWorkflow = async (key: string, name: string, spec: unknown) => {
    const saved = { ...current };
    current.userId = users.founder;
    current.role = 'founder';
    const clock = () => new Date();
    const asApprovalsCaller: ConstructorParameters<typeof ApprovalsAdminService>[2] = caller;
    try {
      await new ApprovalsAdminService(db, audit, asApprovalsCaller, clock).createWorkflow({
        key,
        name,
        spec,
      });
      await new ApprovalsAdminService(db, audit, asSecondPerson(asApprovalsCaller), clock).publish(
        key,
        1,
        SKIP_LIVE_PUBLISHER_CHECK,
      );
    } finally {
      Object.assign(current, saved);
    }
  };
  await publishWorkflow('stock_adjustment', 'Stock adjustment', STOCK_ADJUSTMENT_WORKFLOW_SPEC);

  const setLimit = async (value: string | null) => {
    await run((tx) => settings.set(tx, 'inventory.adjustment.management_npr', value));
  };

  const createBody = (
    overrides: Partial<CreateStockAdjustmentBody> = {},
  ): CreateStockAdjustmentBody => ({
    reasonCode: 'found',
    warehouseId,
    lines: [
      {
        itemId: items.cab,
        locationId: main.locationId,
        quantityDelta: '2',
        unitValueNpr: '120.00',
      },
    ],
    ...overrides,
  });

  const file = async (
    ownerId: string,
    status: 'clean' | 'infected' | 'awaiting_content' = 'clean',
    fileOptions: { ownerType?: string; filename?: string } = {},
  ) => {
    const ownerType = fileOptions.ownerType ?? 'stock_adjustment';
    const filename = fileOptions.filename ?? 'evidence.pdf';
    const documentId = randomUUID();
    await run(async (tx) => {
      await tx.execute(sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${current.scope.tenantId}, ${current.scope.organizationId}, ${ownerType}, ${ownerId})`);
      await tx.execute(sql`INSERT INTO app.document_versions
        (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key, status)
        VALUES (${current.scope.tenantId}, ${current.scope.organizationId}, ${documentId}, 1, ${filename},
                'application/pdf', 128, ${randomUUID()}, ${status})`);
      await tx.execute(sql`UPDATE app.documents SET current_version_id =
        (SELECT id FROM app.document_versions WHERE document_id = ${documentId} ORDER BY version DESC LIMIT 1)
        WHERE id = ${documentId}`);
    });
    return documentId;
  };

  const act = async (
    adjustmentId: string,
    action: ApprovalActionBody['action'],
    comment = 'Checked',
  ) => {
    const view = await service.get(adjustmentId);
    if (view.approvalRequestId === null) throw new Error('the adjustment has no approval request');
    const request = await approvals.get(view.approvalRequestId);
    return approvals.act(
      view.approvalRequestId,
      { action, expectedVersion: request.version, comment },
      randomUUID(),
    );
  };

  return {
    testDb,
    appPool,
    ownerPool,
    db,
    caller,
    scopeA,
    scopeB,
    idpOrgId: tenant.idpOrgId,
    users,
    approverRoles,
    approvals,
    audit,
    settings,
    numbering,
    documents,
    service,
    ledger,
    posting,
    warehouseId,
    main,
    warehouseBId,
    mainB,
    categoryId,
    expenseAccountId,
    items,
    departmentId,
    taxCodeId,
    unitId,
    seedLegacyReceipt,
    as,
    setCaller,
    useScope,
    setLimit,
    createBody,
    file,
    act,
    run,
    actor,
    date,
  };
}

export async function closeStockAdjustmentsFixture(f: StockAdjustmentsFixture): Promise<void> {
  await f.appPool.end();
  await f.ownerPool.end();
  await f.testDb.drop();
}
