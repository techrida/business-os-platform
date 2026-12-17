import { DEFAULT_DATE_FORMAT, DEFAULT_NUMBER_SYSTEMS, EMPTY_COMPANY_PROFILE } from '@bos/contracts';
import type { DeliveryOrderView } from '@bos/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { DbTransaction } from '../../../../platform/db/db.module';
import type { TxScope } from '../../../../platform/db/tx';
import type { TenantRunner } from '../../../../platform/db/tenant-run';
import { resolveTenantScope, type TenantScopeDecision } from '../../../../platform/db/tenant-scope';
import type { RenderSettings } from '../../../quotations/render/quotation-render.sweeper';
import {
  deliveryNoteRenderHandler,
  DeliveryNoteRenderSweeper,
  type RenderCandidate,
  type RenderSource,
  type RenderStore,
} from './delivery-note-render.sweeper';

const NOW = new Date('2026-12-05T00:00:00.000Z');
const PDF = Buffer.from('%PDF-1.4 fake');
const scope1 = {
  tenantId: '10000000-0000-4000-8000-000000000001',
  organizationId: '10000000-0000-4000-8000-000000000002',
};
const scope2 = {
  tenantId: '20000000-0000-4000-8000-000000000001',
  organizationId: '20000000-0000-4000-8000-000000000002',
};
const id = '10000000-0000-4000-8000-000000000003';

const orderView = (deliveryOrderId = id): DeliveryOrderView => ({
  id: deliveryOrderId,
  number: 'DO-2083/84-0001',
  salesOrderId: '10000000-0000-4000-8000-000000000004',
  salesOrderNumber: 'SO-0001',
  customerName: 'Customer',
  warehouseCode: 'MAIN',
  plannedOn: null,
  status: 'dispatched',
  dispatchedAt: NOW.toISOString(),
  customerPartyId: '10000000-0000-4000-8000-000000000005',
  projectId: null,
  warehouseId: '10000000-0000-4000-8000-000000000006',
  shipTo: { line: 'Main Street', city: 'Kathmandu', country: 'NP' },
  contactName: null,
  contactPhone: null,
  holdState: 'no_advance',
  dispatchedOn: '2026-12-05',
  carrierNote: null,
  acknowledgedAt: null,
  receivedByName: null,
  ackDocumentId: null,
  cancelledAt: null,
  cancelReason: null,
  version: 3,
  note: { status: 'pending' },
  can: {
    edit: false,
    reserve: false,
    release: false,
    cancel: false,
    dispatch: false,
    acknowledge: false,
    openReturn: false,
  },
  lines: [
    {
      id: '10000000-0000-4000-8000-000000000007',
      lineNo: 1,
      salesOrderLineId: '10000000-0000-4000-8000-000000000008',
      description: 'Cable',
      itemId: '10000000-0000-4000-8000-000000000009',
      itemCode: 'CAB',
      itemName: 'Cable',
      tracking: 'none',
      unitCode: 'EA',
      quantity: '1.0000',
      orderedQuantity: '1.0000',
      undeliveredQuantity: '0.0000',
      locationId: '10000000-0000-4000-8000-000000000010',
      locationCode: 'MAIN',
      batchId: null,
      batchNo: null,
      serials: [],
      warrantyMonths: null,
    },
  ],
});

const candidate = (
  tenantId: string,
  organizationId: string,
  deliveryOrderId = id,
): RenderCandidate => ({
  tenantId,
  organizationId,
  deliveryOrderId,
});

function fixture(
  over: {
    candidates?: Record<string, RenderCandidate[]>;
    candidatesOf?: RenderCandidate[];
    hasDocument?: boolean;
    failPdf?: boolean;
    givenUp?: boolean;
  } = {},
) {
  const store = {
    candidates: vi.fn(
      (_tx: DbTransaction, scope: TxScope, _now: Date, _limit: number, _after?: string) =>
        Promise.resolve(over.candidates?.[scope.tenantId] ?? []),
    ),
    candidatesOf: vi.fn().mockResolvedValue(over.candidatesOf ?? []),
    load: vi.fn((_tx: DbTransaction, c: RenderCandidate): Promise<RenderSource> =>
      Promise.resolve({
        view: orderView(c.deliveryOrderId),
        sellerLegalName: 'Seller',
      }),
    ),
    lockAndHasDocument: vi.fn().mockResolvedValue(over.hasDocument ?? false),
    orphans: vi.fn().mockResolvedValue([]),
    removeOrphan: vi.fn().mockResolvedValue(undefined),
    discardUnfilled: vi.fn().mockResolvedValue(undefined),
    recordFailure: vi
      .fn()
      .mockResolvedValue({ attempts: over.givenUp ? 4 : 1, givenUp: over.givenUp ?? false }),
    clearFailure: vi.fn().mockResolvedValue(undefined),
  } satisfies RenderStore;
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const documents = {
    createGenerated: vi.fn().mockResolvedValue({ documentId: 'doc-1' }),
    receiveGenerated: vi.fn().mockResolvedValue({}),
  };
  const settings = {
    get: vi.fn((_scope: TxScope, key: string) => {
      if (key === 'entity.profile') return Promise.resolve(EMPTY_COMPANY_PROFILE);
      if (key === 'format.number_systems') return Promise.resolve(DEFAULT_NUMBER_SYSTEMS);
      if (key === 'format.date') return Promise.resolve(DEFAULT_DATE_FORMAT);
      return Promise.resolve(null);
    }),
  } as unknown as RenderSettings;
  const pdf = {
    htmlToPdf: vi.fn(() =>
      over.failPdf ? Promise.reject(new Error('render failed')) : Promise.resolve(PDF),
    ),
  };
  const tenants = {
    runInTenant: vi.fn((scope: TxScope, _actor: unknown, fn: (tx: DbTransaction) => unknown) =>
      Promise.resolve(fn({ marker: 'tx', scope } as unknown as DbTransaction)),
    ),
    forEachTenant: vi.fn(
      async (_job: string, fn: (scope: TxScope, actor: unknown) => Promise<void>) => {
        await fn(scope1, { kind: 'system', id: 'system:tenant-runner' });
        await fn(scope2, { kind: 'system', id: 'system:tenant-runner' });
        return { tenants: 2, failed: [] };
      },
    ),
  } as unknown as TenantRunner;
  const logos = { forScope: vi.fn(() => vi.fn().mockResolvedValue(null)) };
  const sweeper = new DeliveryNoteRenderSweeper(
    store,
    tenants,
    documents,
    settings,
    pdf,
    () => NOW,
    logos,
    audit,
  );
  return { store, audit, documents, settings, pdf, tenants, sweeper };
}

describe('DeliveryNoteRenderSweeper', () => {
  it('renders due delivery notes for each tenant with generated ownership', async () => {
    const c1 = candidate(scope1.tenantId, scope1.organizationId);
    const c2 = candidate(
      scope2.tenantId,
      scope2.organizationId,
      '20000000-0000-4000-8000-000000000003',
    );
    const f = fixture({ candidates: { [scope1.tenantId]: [c1], [scope2.tenantId]: [c2] } });
    await expect(f.sweeper.sweep()).resolves.toMatchObject({ rendered: 2, failed: 0 });
    expect(f.documents.createGenerated).toHaveBeenCalledWith(
      expect.anything(),
      { ownerType: 'delivery_order', ownerId: c1.deliveryOrderId },
      expect.objectContaining({
        filename: 'DO-2083-84-0001.pdf',
        declaredMime: 'application/pdf',
        bytes: PDF,
      }),
    );
    expect(f.tenants.forEachTenant).toHaveBeenCalledOnce();
  });

  it('records a failure and writes one audit event when the last try gives up', async () => {
    const c = candidate(scope1.tenantId, scope1.organizationId);
    const f = fixture({ candidates: { [scope1.tenantId]: [c] }, failPdf: true, givenUp: true });
    await expect(f.sweeper.sweep()).resolves.toMatchObject({ failed: 1 });
    expect(f.store.recordFailure).toHaveBeenCalledWith(expect.anything(), c, 'error', NOW);
    expect(f.audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'delivery_order.pdf_render_failed',
        entityType: 'delivery_orders',
        entityId: c.deliveryOrderId,
      }),
    );
  });

  it('skips a racing render that already stored a note', async () => {
    const c = candidate(scope1.tenantId, scope1.organizationId);
    const f = fixture({ candidates: { [scope1.tenantId]: [c] }, hasDocument: true });
    await expect(f.sweeper.sweep()).resolves.toMatchObject({ skipped: 1, rendered: 0 });
    expect(f.documents.createGenerated).not.toHaveBeenCalled();
  });

  it('renders only the requested delivery order on demand', async () => {
    const c = candidate(scope1.tenantId, scope1.organizationId);
    const f = fixture({ candidatesOf: [c] });
    await expect(f.sweeper.renderNow(scope1, c.deliveryOrderId)).resolves.toEqual(['rendered']);
    expect(f.store.candidatesOf).toHaveBeenCalledWith(
      expect.anything(),
      scope1,
      c.deliveryOrderId,
      NOW,
    );
  });

  it('sets tenant scope before reading settings during on-demand renderNow', async () => {
    const c = candidate(scope1.tenantId, scope1.organizationId);
    const f = fixture({ candidatesOf: [c] });
    const seenScopes: TenantScopeDecision[] = [];
    vi.spyOn(f.settings, 'get').mockImplementation(() => {
      seenScopes.push(resolveTenantScope());
      return Promise.resolve(null);
    });
    const handler = deliveryNoteRenderHandler(f.sweeper, f.tenants);
    await handler.renderNow(scope1, c.deliveryOrderId);
    expect(seenScopes.length).toBeGreaterThan(0);
    for (const decision of seenScopes) {
      expect(decision).toEqual({ kind: 'tenant', tenantId: scope1.tenantId });
    }
  });
});
