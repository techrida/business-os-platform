// Each BullMQ processor runs its work inside one tenant at a time: a sweep once per tenant through forEachTenant, a
// payload job in the payload's tenant. Real: the processor classes and runWithTenantScope. Faked: the services they
// call (each fake records the tenant scope it ran in) and the TenantRunner (fakeTenantRunner, tenants A and B).
import type { Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { ApprovalsSlaProcessor, SLA_JOB } from './modules/approvals/sla.processor';
import { EVIDENCE_SWEEP_JOB, EvidenceSweepProcessor } from './modules/evidence/evidence-sweeper';
import {
  INVOICE_RENDER_SWEEP_JOB,
  InvoiceRenderProcessor,
} from './modules/invoices/render/invoice-render.sweeper';
import {
  PARTY_IMPORT_EXPIRY_SWEEP_JOB,
  PartyImportExpiryProcessor,
} from './modules/party-imports/party-import-expiry.sweeper';
import {
  PO_RENDER_SWEEP_JOB,
  PurchaseOrderRenderProcessor,
} from './modules/procurement/orders/render/purchase-order-render.sweeper';
import {
  QUOTATION_EXPIRY_SWEEP_JOB,
  QuotationExpiryProcessor,
} from './modules/quotations/expiry/quotation-expiry.sweeper';
import {
  QUOTATION_RENDER_SWEEP_JOB,
  QuotationRenderProcessor,
} from './modules/quotations/render/quotation-render.sweeper';
import {
  PAYMENT_PROMISE_SWEEP_JOB,
  PaymentPromiseProcessor,
} from './modules/receivables/promises/payment-promise.sweeper';
import {
  FAKE_SCOPE_A,
  FAKE_SCOPE_B,
  fakeTenantRunner,
} from './platform/db/test/fake-tenant-runner';
import type { TenantRunner } from './platform/db/tenant-run';
import { type TenantScopeDecision, resolveTenantScope } from './platform/db/tenant-scope';

const A = FAKE_SCOPE_A.tenantId;
const B = FAKE_SCOPE_B.tenantId;

const job = (name: string, data: unknown = {}) => ({ name, data }) as unknown as Job;

function twoTenants() {
  return fakeTenantRunner({ scopes: [FAKE_SCOPE_A, FAKE_SCOPE_B] });
}

interface Processing {
  process(job: Job): Promise<unknown>;
}

type ProcessorClass = new (service: never, tenants: TenantRunner) => Processing;

describe('sweeps', () => {
  const rows: [string, ProcessorClass, string, string, unknown][] = [
    ['approvals', ApprovalsSlaProcessor, 'tick', SLA_JOB, undefined],
    ['evidence.sweep', EvidenceSweepProcessor, 'sweep', EVIDENCE_SWEEP_JOB, { removed: 0 }],
    ['invoice.render', InvoiceRenderProcessor, 'sweep', INVOICE_RENDER_SWEEP_JOB, undefined],
    [
      'party-import.expiry',
      PartyImportExpiryProcessor,
      'sweep',
      PARTY_IMPORT_EXPIRY_SWEEP_JOB,
      undefined,
    ],
    [
      'purchase-order.render',
      PurchaseOrderRenderProcessor,
      'sweep',
      PO_RENDER_SWEEP_JOB,
      undefined,
    ],
    ['quotation.expiry', QuotationExpiryProcessor, 'sweep', QUOTATION_EXPIRY_SWEEP_JOB, undefined],
    ['quotation.render', QuotationRenderProcessor, 'sweep', QUOTATION_RENDER_SWEEP_JOB, undefined],
    ['payment-promise', PaymentPromiseProcessor, 'sweep', PAYMENT_PROMISE_SWEEP_JOB, undefined],
  ];

  it.each(rows)(
    'G1 %s: the sweep runs once in every tenant',
    async (_queue, Processor, method, name, value) => {
      const { runner, jobs } = twoTenants();
      const seen: TenantScopeDecision[] = [];
      const service = {
        [method]: vi.fn(async () => {
          seen.push(resolveTenantScope());
          return value;
        }),
      };
      await new Processor(service as never, runner).process(job(name));
      expect(jobs).toEqual([name]);
      expect(seen).toEqual([
        { kind: 'tenant', tenantId: A },
        { kind: 'tenant', tenantId: B },
      ]);
    },
  );

  it('G2 a sweep fails the job after every tenant ran when one tenant failed', async () => {
    const { runner } = twoTenants();
    const tick = vi.fn(async () => {
      const decision = resolveTenantScope();
      if (decision.kind === 'tenant' && decision.tenantId === A) throw new Error('boom');
    });
    const processor = new ApprovalsSlaProcessor({ tick } as never, runner);
    await expect(processor.process(job(SLA_JOB))).rejects.toThrow(
      new Error(`approvals.sla: 1 of 2 tenant(s) failed: ${A}: boom`),
    );
    expect(tick).toHaveBeenCalledTimes(2);
  });
});
