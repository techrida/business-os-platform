import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { documentVersions, documents } from '@bos/db';
import { ConflictException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import {
  type Actor,
  type DbTransaction,
  systemActor,
  type TxScope,
  withTx,
} from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import { SignedLinks, type LinkStore } from '../../../../platform/documents/signed-link';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { DiskStorageAdapter } from '../../../../platform/documents/storage.adapter';
import { fakeTenantRunner } from '../../../../platform/db/test/fake-tenant-runner';
import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../../quotations/drafting/quotation.fixture';
import { NO_DOCUMENT_LOGO_RESOLVER } from '../../../quotations/render/issuer';
import type {
  RenderLogos,
  RenderSettings,
} from '../../../quotations/render/quotation-render.sweeper';
import { MAX_RENDER_ATTEMPTS, RETRY_PAUSE_MAX_MS } from '../../../quotations/render/render-retry';
import { LedgerService } from '../../../ledger/ledger.service';
import { DeliveryGate } from '../../../sales-orders/delivery-gate';
import { NumberingService } from '../../../../platform/settings/numbering.service';
import { SerialRegisterService } from '../../stock/serials/serial-register.service';
import { StockLedgerService } from '../../stock/stock-ledger.service';
import { DeliveryOrdersService } from '../delivery-orders.service';
import { insertConfirmedSalesOrder } from '../testing/delivery-order-fixture';
import type { DeliveryOrdersCaller } from '../delivery-orders.caller';
import { DeliveryDispatchService } from '../dispatch/delivery-dispatch.service';
import { DeliveryNoteDocumentService } from './delivery-note-document.service';
import {
  DeliveryNoteRenderSweeper,
  drizzleDeliveryNoteRenderStore,
} from './delivery-note-render.sweeper';
import {
  drizzleDeliveryOrderHeadLoader,
  DeliveryOrderOwnerPolicy,
} from './delivery-order-owner.policy';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'integration-test-link-secret-longer-than-32-chars';
const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'),
  Buffer.alloc(128, 0x20),
]);

class MemoryStore implements LinkStore {
  private readonly keys = new Set<string>();
  async claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return false;
    this.keys.add(key);
    return true;
  }
}

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: QuotationFixtureDb;
let fixture: QuotationFixture;
let scope: TxScope;
let unitId = '';
let categoryId = '';
let warehouseId = '';
let locationId = '';
let itemId = '';
let storageRoot = '';
let documentsService: DocumentsService;
let sweeper: DeliveryNoteRenderSweeper;
let documentRoute: DeliveryNoteDocumentService;
let orders: DeliveryOrdersService;
let clock: Date;
let pdfFails = false;
const pdfInputs: string[] = [];
const grants: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
  ['inventory.delivery.dispatch', 'all'],
  ['inventory.delivery.acknowledge', 'all'],
]);
const activeScope: { value: TxScope } = { value: { tenantId: '', organizationId: '' } };
const caller = {
  current: () => ({
    scope: activeScope.value,
    actor: {
      kind: 'user' as const,
      id: fixture.ownerUserId,
      correlationId: `render-${randomUUID()}`,
    },
    principal: {
      userId: fixture.ownerUserId,
      zitadelUserId: 'z-render-test',
      ...activeScope.value,
      orgKind: 'staff' as const,
      partyId: null,
      idpOrgId: 'unused',
      roles: [],
      departmentId: null,
      status: 'active' as const,
      grants,
    } satisfies Principal,
  }),
} as unknown as DeliveryOrdersCaller;
const userActor = (): Actor => ({
  kind: 'user',
  id: fixture.ownerUserId,
  correlationId: `render-${randomUUID()}`,
});
const run = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(db, scope, userActor(), fn);
const auditPort = { record: vi.fn().mockResolvedValue(undefined) };
const queue = { add: vi.fn().mockResolvedValue({}) };
const authz = { assert: vi.fn() };
const linkStore = new MemoryStore();
const settings = { get: vi.fn(async () => null) } as unknown as RenderSettings;
const logos: RenderLogos = { forScope: () => NO_DOCUMENT_LOGO_RESOLVER };
const pdf = {
  htmlToPdf: vi.fn(async (html: string) => {
    pdfInputs.push(html);
    if (pdfFails) throw new Error('renderer unavailable');
    return PDF;
  }),
};

async function insertId(query: ReturnType<typeof sql>): Promise<string> {
  return run(async (tx) => (await tx.execute<{ id: string }>(query)).rows[0]?.id ?? '');
}

async function dispatchedOrder() {
  const order = await run((tx) =>
    insertConfirmedSalesOrder(
      tx,
      scope,
      {
        customerPartyId: fixture.customerPartyId,
        opportunityId: fixture.opportunityId,
        taxCodeId: fixture.taxCodeVat13Id,
      },
      [{ quantity: '1', supplyKind: 'goods', catalogItemId: itemId }],
    ),
  );
  const created = await orders.create(
    {
      salesOrderId: order.salesOrderId,
      warehouseId,
      lines: [{ salesOrderLineId: order.lineIds[0]!, itemId, quantity: '1' }],
    },
    randomUUID(),
  );
  const reserved = await orders.reserve(
    created.id,
    {
      lines: [{ lineId: created.lines[0]!.id, locationId }],
      expectedVersion: created.version,
    },
    randomUUID(),
  );
  const dispatch = new DeliveryDispatchService(
    db,
    caller,
    stock,
    new DeliveryGate(db, new LedgerService()),
    new AuditService(db),
    new EventsService(),
    {
      post: vi.fn(
        async (
          _tx: DbTransaction,
          _scope: TxScope,
          _actor: Actor,
          event: { accountingDate: string },
        ) => ({ created: true, accountingDate: event.accountingDate }),
      ),
    } as never,
  );
  const shipped = await dispatch.dispatch(
    created.id,
    {
      dispatchedOn: '2026-12-15',
      expectedVersion: reserved.version,
    },
    randomUUID(),
  );
  return { order, created, shipped };
}

async function signedUpload(ownerId: string): Promise<void> {
  const documentId = randomUUID();
  await run(async (tx) => {
    await tx.insert(documents).values({
      id: documentId,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerType: 'delivery_order',
      ownerId,
      createdBy: fixture.ownerUserId,
    });
    await tx.insert(documentVersions).values({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      documentId,
      version: 1,
      filename: 'signed.pdf',
      declaredMime: 'application/pdf',
      detectedMime: 'application/pdf',
      sizeBytes: 256,
      storageKey: `${scope.tenantId}/${documentId}`,
      status: 'clean',
      uploadedBy: fixture.ownerUserId,
    });
  });
}

let stock: StockLedgerService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  fixture = await seedQuotationFixture(db);
  scope = { tenantId: fixture.tenantId, organizationId: fixture.entityId };
  activeScope.value = scope;
  unitId = await insertId(
    sql`SELECT id FROM app.sales_units WHERE tenant_id = ${scope.tenantId} AND code = 'pcs'`,
  );
  categoryId = await insertId(sql`INSERT INTO app.catalog_categories (tenant_id, code, name)
    VALUES (${scope.tenantId}, 'RENDER', 'Render test') RETURNING id`);
  warehouseId =
    await insertId(sql`INSERT INTO app.warehouses (tenant_id, organization_id, code, name, is_default)
    VALUES (${scope.tenantId}, ${scope.organizationId}, 'RENDER-W', 'Render', true) RETURNING id`);
  locationId =
    await insertId(sql`INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
    VALUES (${scope.tenantId}, ${scope.organizationId}, ${warehouseId}, 'RENDER-MAIN', 'Main', 'storage') RETURNING id`);
  itemId =
    await insertId(sql`INSERT INTO app.catalog_items (tenant_id, code, name, item_type, tracking, unit_id, category_id)
    VALUES (${scope.tenantId}, ${`RENDER-${randomUUID().slice(0, 8)}`}, 'Render item', 'stock', 'none', ${unitId}, ${categoryId}) RETURNING id`);
  stock = new StockLedgerService(new SerialRegisterService());
  await run((tx) =>
    stock.postIn(
      tx,
      scope,
      userActor(),
      {
        sourceType: 'receipt',
        sourceId: randomUUID(),
        occurredOn: '2026-12-15',
      },
      [
        {
          sourceLineId: randomUUID(),
          movementType: 'receipt',
          itemId,
          place: { warehouseId, locationId, batchId: null },
          quantity: '20',
          valueNpr: '2000.00',
        },
      ],
    ),
  );
  orders = new DeliveryOrdersService(
    db,
    caller,
    stock,
    new NumberingService(),
    new AuditService(db),
  );

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-delivery-render-'));
  const storage = new DiskStorageAdapter(storageRoot);
  documentsService = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, linkStore),
    queue as unknown as Queue,
    authz as never,
    auditPort as never,
  );
  documentsService.registerOwner(new DeliveryOrderOwnerPolicy(drizzleDeliveryOrderHeadLoader(db)));
  const store = drizzleDeliveryNoteRenderStore(db);
  const tenants = fakeTenantRunner({ scopes: [scope], db });
  clock = new Date('2026-12-15T04:00:00Z');
  sweeper = new DeliveryNoteRenderSweeper(
    store,
    tenants.runner,
    documentsService,
    settings,
    pdf,
    () => clock,
    logos,
    new AuditService(db),
  );
  documentRoute = new DeliveryNoteDocumentService(
    db,
    documentsService,
    caller,
    new AuditService(db),
    { nudge: vi.fn().mockResolvedValue(undefined) } as never,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

beforeEach(() => {
  pdfFails = false;
  pdfInputs.length = 0;
  pdf.htmlToPdf.mockClear();
  queue.add.mockClear();
});

describe('delivery note render end to end', () => {
  it('renders one clean shared-owner note, issues a link, and ignores a signed user upload', async () => {
    const { created } = await dispatchedOrder();
    const result = await sweeper.sweep();
    expect(result).toMatchObject({ rendered: 1, failed: 0 });
    const note = await ownerPool.query<{
      document_id: string;
      created_by: string | null;
      filename: string;
      status: string;
    }>(
      `SELECT d.id AS document_id, d.created_by, v.filename, v.status
          FROM app.documents d JOIN app.document_versions v ON v.document_id = d.id
         WHERE d.owner_type = 'delivery_order' AND d.owner_id = $1`,
      [created.id],
    );
    expect(note.rows).toHaveLength(1);
    expect(note.rows[0]).toMatchObject({
      created_by: null,
      filename: expect.stringMatching(/\.pdf$/),
      status: 'clean',
    });
    expect((await orders.get(created.id)).note.status).toBe('ready');
    expect(await documentRoute.link(created.id)).toMatchObject({
      url: expect.stringContaining('/v1/files/'),
    });
    expect((await sweeper.sweep()).rendered).toBe(0);
    expect(pdfInputs[0]).toContain('Delivery note');

    const next = await dispatchedOrder();
    await signedUpload(next.created.id);
    const second = await sweeper.sweep();
    expect(second.rendered).toBe(1);
    const rows = await ownerPool.query<{ created_by: string | null }>(
      "SELECT created_by FROM app.documents WHERE owner_type = 'delivery_order' AND owner_id = $1 ORDER BY created_at",
      [next.created.id],
    );
    expect(rows.rows.map((row) => row.created_by)).toEqual([fixture.ownerUserId, null]);
  });

  it('records a final failure, refuses its link, then lets staff retry it', async () => {
    const { created } = await dispatchedOrder();
    pdfFails = true;
    for (let attempt = 0; attempt < MAX_RENDER_ATTEMPTS; attempt += 1) {
      expect(await sweeper.renderNow(scope, created.id)).toEqual(['failed']);
      clock = new Date(clock.getTime() + RETRY_PAUSE_MAX_MS + 1);
    }
    expect((await orders.get(created.id)).note.status).toBe('failed');
    await expect(documentRoute.link(created.id)).rejects.toBeInstanceOf(ConflictException);
    await expect(documentRoute.retry(created.id)).resolves.toEqual({ state: 'queued' });
    expect((await orders.get(created.id)).note.status).toBe('pending');
    await expect(documentRoute.retry(created.id)).rejects.toBeInstanceOf(ConflictException);
    const failedAudit = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM audit.audit_events WHERE entity_id = $1 AND action = 'delivery_order.pdf_render_failed'",
      [created.id],
    );
    expect(failedAudit.rows[0]?.count).toBe('1');
    const retries = await ownerPool.query<{ count: string }>(
      "SELECT count(*) FROM audit.audit_events WHERE entity_id = $1 AND action = 'delivery_order.pdf_retry_requested'",
      [created.id],
    );
    expect(retries.rows[0]?.count).toBe('1');
  });
});
