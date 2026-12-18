import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ConflictException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { TxScope } from '../../../../platform/db/tx';
import { EventsService } from '../../../../platform/events/events.service';
import { SignedLinks, type LinkStore } from '../../../../platform/documents/signed-link';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { DiskStorageAdapter } from '../../../../platform/documents/storage.adapter';
import { fakeTenantRunner } from '../../../../platform/db/test/fake-tenant-runner';
import { NO_DOCUMENT_LOGO_RESOLVER } from '../../../quotations/render/issuer';
import type {
  RenderLogos,
  RenderSettings,
} from '../../../quotations/render/quotation-render.sweeper';
import { MAX_RENDER_ATTEMPTS, RETRY_PAUSE_MAX_MS } from '../../../quotations/render/render-retry';
import { LedgerService } from '../../../ledger/ledger.service';
import { DeliveryGate } from '../../../sales-orders/delivery-gate';
import { createRecordingPostingPort } from '../../test/harness';
import { DeliveryDispatchService } from '../dispatch/delivery-dispatch.service';
import { createDeliveryHarness, type DeliveryHarness } from '../test/harness';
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
  claim(key: string): Promise<boolean> {
    if (this.keys.has(key)) return Promise.resolve(false);
    this.keys.add(key);
    return Promise.resolve(true);
  }
}

let h: DeliveryHarness;
let ownerPool: DeliveryHarness['ownerPool'];
let fixture: DeliveryHarness['f'];
let scope: TxScope;
let warehouseId = '';
let locationId = '';
let itemId = '';
let storageRoot = '';
let documentsService: DocumentsService;
let sweeper: DeliveryNoteRenderSweeper;
let documentRoute: DeliveryNoteDocumentService;
let orders: DeliveryHarness['orders'];
let clock: Date;
let pdfFails = false;
const pdfInputs: string[] = [];
const grants: Principal['grants'] = new Map([
  ['inventory.stock.read', 'all'],
  ['inventory.delivery.prepare', 'all'],
  ['inventory.delivery.dispatch', 'all'],
  ['inventory.delivery.acknowledge', 'all'],
]);
const auditPort = { record: vi.fn().mockResolvedValue(undefined) };
const queue = { add: vi.fn().mockResolvedValue({}) };
const authz = { assert: vi.fn() };
const linkStore = new MemoryStore();
const settings = { get: vi.fn(() => Promise.resolve(null)) } as unknown as RenderSettings;
const logos: RenderLogos = { forScope: () => NO_DOCUMENT_LOGO_RESOLVER };
const pdf = {
  htmlToPdf: vi.fn((html: string) => {
    pdfInputs.push(html);
    if (pdfFails) return Promise.reject(new Error('renderer unavailable'));
    return Promise.resolve(PDF);
  }),
};

async function dispatchedOrder() {
  const order = await h.seedConfirmedOrder([
    { quantity: '1', supplyKind: 'goods', catalogItemId: itemId },
  ]);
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
    h.db,
    h.caller,
    h.ledger,
    new DeliveryGate(h.db, new LedgerService()),
    h.audit,
    new EventsService(),
    createRecordingPostingPort(),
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

const signedUpload = async (ownerId: string): Promise<void> => {
  await h.insertSignedNote(ownerId, 'clean', h.f.ownerUserId);
};

beforeAll(async () => {
  h = await createDeliveryHarness({
    grants,
    categoryCode: 'RENDER',
    categoryName: 'Render test',
    warehouseCode: 'RENDER-W',
    warehouseName: 'Render',
    mainCode: 'RENDER-MAIN',
    mainName: 'Main',
  });
  ({ ownerPool, f: fixture, scopeA: scope, orders, warehouseId, mainId: locationId } = h);
  itemId = await h.newItem({ code: 'RENDER', name: 'Render item' });
  await h.receive({ itemId, quantity: '20', valueNpr: '2000.00', occurredOn: '2026-12-15' });

  storageRoot = await mkdtemp(join(tmpdir(), 'bos-delivery-render-'));
  const storage = new DiskStorageAdapter(storageRoot);
  documentsService = new DocumentsService(
    h.db,
    storage,
    new SignedLinks(SECRET, linkStore),
    queue as unknown as Queue,
    authz,
    auditPort,
  );
  documentsService.registerOwner(
    new DeliveryOrderOwnerPolicy(drizzleDeliveryOrderHeadLoader(h.db)),
  );
  const store = drizzleDeliveryNoteRenderStore(h.db);
  const tenants = fakeTenantRunner({ scopes: [scope], db: h.db });
  clock = new Date('2026-12-15T04:00:00Z');
  sweeper = new DeliveryNoteRenderSweeper(
    store,
    tenants.runner,
    documentsService,
    settings,
    pdf,
    () => clock,
    logos,
    new AuditService(h.db),
  );
  documentRoute = new DeliveryNoteDocumentService(
    h.db,
    documentsService,
    h.caller,
    new AuditService(h.db),
    { nudge: vi.fn().mockResolvedValue(undefined) } as never,
  );
});

afterAll(async () => {
  if (h) await h.close();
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
      status: 'clean',
    });
    expect(note.rows[0]?.filename).toMatch(/\.pdf$/);
    expect((await orders.get(created.id)).note.status).toBe('ready');
    const link = await documentRoute.link(created.id);
    expect(link.url).toContain('/v1/files/');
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
