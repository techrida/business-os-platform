import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { SalesOrderDetailSchema, type EvidencePolicy } from '@bos/contracts';
import { UnprocessableEntityException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { systemActor, withTx } from '../../platform/db/tx';
import { NumberingService } from '../../platform/settings/numbering.service';
import {
  CONTRACT_LINKS_NOW as NOW,
  createContractLinksHarness,
  type AcceptedQuotation,
} from '../contracts/links/test/harness';
import { LedgerService } from '../ledger/ledger.service';
import { SalesOrdersService } from './sales-orders.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const h = createContractLinksHarness({ storagePrefix: 'bos-sales-order-contract-', now: NOW });
const {
  acceptedQuotation,
  approvedVersion: approvedContract,
  signedVersion: signedContract,
  contractSalesOrder,
  auditCount,
  staffPrincipal,
  staffActor,
} = h;

let db: typeof h.db;
let pool: typeof h.pool;
let ownerPool: typeof h.ownerPool;
let scope: typeof h.scope;
let settings: typeof h.settings;
let salesOrders: SalesOrdersService;

beforeAll(async () => {
  await h.setup();
  db = h.db;
  pool = h.pool;
  ownerPool = h.ownerPool;
  scope = h.scope;
  settings = h.settings;

  const salesPrincipal = staffPrincipal(h.fixture.ownerUserId, 'accountant');
  const actor = staffActor(h.fixture.ownerUserId);
  salesOrders = new SalesOrdersService(
    db,
    settings,
    new NumberingService(),
    h.audit,
    new LedgerService(),
    { current: () => ({ scope, actor, principal: salesPrincipal }) },
    () => NOW,
  );
});

afterAll(async () => {
  await h.teardown();
});

describe('sales-order contract evidence (C17)', () => {
  it('O1 a portal acceptance waits without a signed contract', async () => {
    await setPolicy('contract');
    const accepted = await acceptedQuotation();
    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(accepted.orderId));
    expect(detail.draft?.blocker).toBe('evidence_not_confirmed');
    expect(detail.can?.confirm).toBe(false);
    expect(await statusOf(confirm(accepted))).toEqual({
      status: 422,
      code: 'evidence_not_confirmed',
    });
  });

  it('O2 a signed contract lets the order confirm with no uploaded file', async () => {
    await setPolicy('contract');
    const accepted = await acceptedQuotation();
    const contract = await signedContract(accepted);

    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(accepted.orderId));
    expect(detail.draft?.blocker).toBeNull();
    expect(detail.draft?.evidenceStatus).toBe('confirmed');
    expect(detail.draft?.missing).toEqual([]);
    expect(detail.can?.confirm).toBe(true);

    const confirmed = await confirm(accepted, `c17-order-confirm-${randomUUID()}`);
    expect(confirmed.order.status).toBe('confirmed');
    expect(await confirm(accepted, `c17-order-repeat-${randomUUID()}`)).toMatchObject({
      order: { id: accepted.orderId, status: 'confirmed' },
    });
    const evidence = await pool.query<{
      evidence_kind: string;
      document_id: string;
      created_by: string | null;
    }>(
      'SELECT evidence_kind, document_id, created_by FROM app.sales_order_evidence WHERE sales_order_id = $1',
      [accepted.orderId],
    );
    expect(evidence.rows).toEqual([
      { evidence_kind: 'contract', document_id: contract.documentId, created_by: null },
    ]);
    expect(await contractSalesOrder(contract.contractId)).toBe(accepted.orderId);
    expect(await auditCount(contract.contractId, 'contract.evidence_filed')).toBe(1);
    expect(await salesOrderConfirmedContract(accepted.orderId)).toBe(contract.contractId);
  });

  it('O3 policy both still needs the purchase order', async () => {
    await setPolicy('both');
    const accepted = await acceptedQuotation();
    await signedContract(accepted);
    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(accepted.orderId));
    expect(detail.draft?.blocker).toBe('evidence_not_confirmed');
    expect(detail.draft?.missing).toEqual(['purchase_order']);
  });

  it('O4 the order detail names the contract', async () => {
    await setPolicy('signed_quote');
    const withContract = await acceptedQuotation();
    const draft = await approvedContract(withContract);
    const detail = SalesOrderDetailSchema.parse(await salesOrders.detail(withContract.orderId));
    expect(detail.contract).toEqual({
      id: draft.contractId,
      number: draft.number,
      status: 'draft',
    });

    const withoutContract = await acceptedQuotation();
    expect((await salesOrders.detail(withoutContract.orderId)).contract).toBeNull();

    const cancelled = await acceptedQuotation();
    const cancelledContract = await approvedContract(cancelled);
    await withTx(db, scope, systemActor('c17-cancel-contract-fixture'), (tx) =>
      tx.execute(
        sql`UPDATE app.contracts SET status = 'cancelled' WHERE id = ${cancelledContract.contractId}::uuid`,
      ),
    );
    expect((await salesOrders.detail(cancelled.orderId)).contract).toBeNull();
  });
});

async function setPolicy(policy: EvidencePolicy): Promise<void> {
  await withTx(db, scope, systemActor('c17-policy-fixture'), (tx) =>
    settings.set(tx, 'sales.evidence_policy', policy),
  );
}

function confirm(accepted: AcceptedQuotation, key = `c17-confirm-${randomUUID()}`) {
  return salesOrders.confirmFromQuotation(
    { quotationVersionId: accepted.versionId, evidenceDocumentIds: [] },
    key,
  );
}

async function salesOrderConfirmedContract(orderId: string): Promise<string | null> {
  const result = await ownerPool.query<{ contract_id: string | null }>(
    `SELECT after->>'contractId' AS contract_id FROM audit.audit_events
      WHERE entity_type = 'sales_orders' AND entity_id = $1 AND action = 'sales_order.confirmed'`,
    [orderId],
  );
  return result.rows[0]?.contract_id ?? null;
}

async function statusOf(
  promise: Promise<unknown>,
): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof UnprocessableEntityException)) throw error;
    const response = error.getResponse();
    const code =
      typeof response === 'object' && response !== null && 'code' in response
        ? String(response.code)
        : undefined;
    return { status: error.getStatus(), code };
  }
  throw new Error('expected confirm to reject');
}
