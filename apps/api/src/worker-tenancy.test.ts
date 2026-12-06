// Each BullMQ processor runs its work inside one tenant at a time: a sweep once per tenant through forEachTenant, a
// payload job in the payload's tenant. Real: the processor classes and runWithTenantScope. Faked: the services they
// call (each fake records the tenant scope it ran in) and the TenantRunner (fakeTenantRunner, tenants A and B).
import type { Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';

import { ApprovalsSlaProcessor, SLA_JOB } from './modules/approvals/sla.processor';
import { LEGACY_LOGO_JOB, LegacyLogoMigrator } from './modules/images/legacy-logo.migrator';
import {
  PORTAL_LOGIN_POLICY_JOB,
  PortalLoginPolicyReconciler,
} from './modules/portal-access/portal-login-policy.reconciler';
import { EVIDENCE_SWEEP_JOB, EvidenceSweepProcessor } from './modules/evidence/evidence-sweeper';
import { INVOICE_RENDER_ONE_JOB } from './modules/invoices/render/invoice-render.nudge';
import {
  INVOICE_RENDER_SWEEP_JOB,
  InvoiceRenderProcessor,
} from './modules/invoices/render/invoice-render.sweeper';
import {
  PARTY_IMPORT_EXPIRY_SWEEP_JOB,
  PartyImportExpiryProcessor,
} from './modules/party-imports/party-import-expiry.sweeper';
import { PO_RENDER_ONE_JOB } from './modules/procurement/orders/render/purchase-order-render.nudge';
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
  quotationRenderHandler,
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
import { OUTBOX_DRAIN_JOB } from './platform/notify/notify.constants';
import {
  DOCUMENT_RENDER_ONE_JOB,
  DOCUMENT_RENDER_SWEEP_JOB,
  type DocumentRenderKind,
} from './platform/render/document-render.constants';
import { DocumentRenderProcessor } from './platform/render/document-render.processor';
import {
  type DocumentRenderHandler,
  DocumentRenderRegistry,
} from './platform/render/document-render.registry';
import { OutboxProcessor } from './platform/notify/outbox.processor';
import {
  USERS_LOCK_EXPIRY_JOB,
  USERS_RECONCILE_JOB,
  USERS_SYNC_JOB,
} from './platform/users/users.constants';
import { UsersProcessor } from './platform/users/users.processor';
import {
  DOCS_SCAN_SWEEP_JOB,
  ScanProcessor,
  ScanSweepProcessor,
} from './platform/documents/scan.processor';
import type { ScanJobData } from './platform/documents/documents.ports';
import {
  VENDOR_KYC_EXPIRY_JOB,
  VendorKycExpiryProcessor,
} from './modules/vendors/vendor-kyc-expiry.worker.module';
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

type RenderHandlerFor = (sweeper: never, tenants: TenantRunner) => DocumentRenderHandler;

/** The shared document render processor with one document type's handler registered. */
function renderProcessor(handlerFor: RenderHandlerFor, sweeper: unknown, tenants: TenantRunner) {
  const registry = new DocumentRenderRegistry();
  registry.register(handlerFor(sweeper as never, tenants));
  return new DocumentRenderProcessor(registry);
}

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
    ['payment-promise', PaymentPromiseProcessor, 'sweep', PAYMENT_PROMISE_SWEEP_JOB, undefined],
  ];

  it.each(rows)(
    'G1 %s: the sweep runs once in every tenant',
    async (_queue, Processor, method, name, value) => {
      const { runner, jobs } = twoTenants();
      const seen: TenantScopeDecision[] = [];
      const service = {
        [method]: vi.fn(() => {
          seen.push(resolveTenantScope());
          return Promise.resolve(value);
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

  // The render sweeps run as handlers of the shared document.render.sweep job; each still labels its forEachTenant
  // run with its own old sweep name.
  const renderSweepRows: [DocumentRenderKind, RenderHandlerFor, string][] = [
    ['quotation', quotationRenderHandler, QUOTATION_RENDER_SWEEP_JOB],
  ];

  it.each(renderSweepRows)(
    'G1 document.render %s: the sweep runs once in every tenant',
    async (_kind, handlerFor, label) => {
      const { runner, jobs } = twoTenants();
      const seen: TenantScopeDecision[] = [];
      const sweeper = {
        sweep: vi.fn(() => {
          seen.push(resolveTenantScope());
          return Promise.resolve();
        }),
      };
      await renderProcessor(handlerFor, sweeper, runner).process(job(DOCUMENT_RENDER_SWEEP_JOB));
      expect(jobs).toEqual([label]);
      expect(seen).toEqual([
        { kind: 'tenant', tenantId: A },
        { kind: 'tenant', tenantId: B },
      ]);
    },
  );

  it('G2 a sweep fails the job after every tenant ran when one tenant failed', async () => {
    const { runner } = twoTenants();
    const tick = vi.fn(() => {
      const decision = resolveTenantScope();
      if (decision.kind === 'tenant' && decision.tenantId === A) {
        return Promise.reject(new Error('boom'));
      }
      return Promise.resolve();
    });
    const processor = new ApprovalsSlaProcessor({ tick } as never, runner);
    await expect(processor.process(job(SLA_JOB))).rejects.toThrow(
      new Error(`approvals.sla: 1 of 2 tenant(s) failed: ${A}: boom`),
    );
    expect(tick).toHaveBeenCalledTimes(2);
  });
});

describe('payload jobs', () => {
  const B_ORG = FAKE_SCOPE_B.organizationId;
  const ID = '00000000-0000-4000-8000-0000000000c1';
  const renderRows: [string, ProcessorClass, string, string][] = [
    ['invoice.render one', InvoiceRenderProcessor, 'renderNow', INVOICE_RENDER_ONE_JOB],
    ['purchase-order.render one', PurchaseOrderRenderProcessor, 'renderNow', PO_RENDER_ONE_JOB],
  ];

  it.each(renderRows)(
    "G3 %s: a payload job runs in the payload's tenant only",
    async (_queue, Processor, method, name) => {
      const { runner, jobs } = twoTenants();
      const seen: TenantScopeDecision[] = [];
      const service = {
        [method]: vi.fn(() => {
          seen.push(resolveTenantScope());
          return Promise.resolve();
        }),
      };
      await new Processor(service as never, runner).process(
        job(name, { tenantId: B, organizationId: B_ORG, id: ID }),
      );
      expect(seen).toEqual([{ kind: 'tenant', tenantId: B }]);
      expect(jobs).toEqual([]);
    },
  );

  const renderOneRows: [DocumentRenderKind, RenderHandlerFor, string][] = [
    ['quotation', quotationRenderHandler, 'renderOne'],
  ];

  it.each(renderOneRows)(
    "G3 document.render one %s: a payload job runs in the payload's tenant only",
    async (kind, handlerFor, method) => {
      const { runner, jobs } = twoTenants();
      const seen: TenantScopeDecision[] = [];
      const sweeper = {
        [method]: vi.fn(() => {
          seen.push(resolveTenantScope());
          return Promise.resolve();
        }),
      };
      await renderProcessor(handlerFor, sweeper, runner).process(
        job(DOCUMENT_RENDER_ONE_JOB, { kind, tenantId: B, organizationId: B_ORG, id: ID }),
      );
      expect(seen).toEqual([{ kind: 'tenant', tenantId: B }]);
      expect(jobs).toEqual([]);
    },
  );

  it("G3 docs.scan: a payload job runs in the payload's tenant only", async () => {
    const { jobs } = twoTenants();
    const seen: TenantScopeDecision[] = [];
    const processor = new ScanProcessor(
      {} as never,
      {} as never,
      null,
      {} as never,
      {} as never,
      'off',
    );
    vi.spyOn(processor, 'scanVersion').mockImplementation(() => {
      seen.push(resolveTenantScope());
      return Promise.resolve('clean');
    });
    const scanJob = {
      name: 'scan',
      data: { versionId: ID, tenantId: B, organizationId: B_ORG },
      attemptsMade: 0,
      opts: {},
    } as unknown as Job<ScanJobData>;
    await processor.process(scanJob);
    expect(seen).toEqual([{ kind: 'tenant', tenantId: B }]);
    expect(jobs).toEqual([]);
  });
});

describe('sweep sums', () => {
  it("G4 evidence adds up every tenant's result", async () => {
    const { runner } = twoTenants();
    const sweep = vi
      .fn()
      .mockResolvedValueOnce({ removed: 2 })
      .mockResolvedValueOnce({ removed: 4 });
    const result = await new EvidenceSweepProcessor({ sweep } as never, runner).process(
      job(EVIDENCE_SWEEP_JOB),
    );
    expect(result).toEqual({ removed: 6 });
  });

  it("G4 vendor KYC adds up every tenant's result", async () => {
    const { runner } = twoTenants();
    const run = vi
      .fn()
      .mockResolvedValueOnce({ suspended: ['v1'] })
      .mockResolvedValueOnce({ suspended: ['v2'] });
    const result = await new VendorKycExpiryProcessor({ run } as never, runner).process(
      job(VENDOR_KYC_EXPIRY_JOB),
    );
    expect(result).toEqual({ suspended: ['v1', 'v2'] });
  });

  it("G4 scan sweep adds up every tenant's result", async () => {
    const { runner, jobs } = twoTenants();
    const sweeper = new ScanSweepProcessor(
      {} as never,
      {} as never,
      {} as never,
      'clamav',
      null,
      runner,
    );
    vi.spyOn(sweeper, 'sweep')
      .mockResolvedValueOnce({ requeued: 1, reset: 0, finished: 2, missing: 0 })
      .mockResolvedValueOnce({ requeued: 1, reset: 0, finished: 2, missing: 0 });
    const result = await sweeper.process(job(DOCS_SCAN_SWEEP_JOB));
    expect(result).toEqual({ requeued: 2, reset: 0, finished: 4, missing: 0 });
    expect(jobs).toEqual([DOCS_SCAN_SWEEP_JOB]);
  });

  it('G7 the scan sweep refuses to run without TenantRunner', async () => {
    const sweeper = new ScanSweepProcessor({} as never, {} as never, {} as never, 'clamav', null);
    await expect(sweeper.process(job(DOCS_SCAN_SWEEP_JOB))).rejects.toThrow(
      new Error('scan sweep needs TenantRunner'),
    );
  });
});

describe('outbox', () => {
  it("G5 the outbox drains each tenant with that tenant's id", async () => {
    const { runner, jobs } = twoTenants();
    const calls: [string | undefined, TenantScopeDecision][] = [];
    const drainOnce = vi.fn((tenantId?: string) => {
      calls.push([tenantId, resolveTenantScope()]);
      return Promise.resolve({ claimed: 1, sent: 1, failed: 0, dead: 0 });
    });
    await new OutboxProcessor({ drainOnce } as never, runner).process(job(OUTBOX_DRAIN_JOB));
    expect(calls).toEqual([
      [A, { kind: 'tenant', tenantId: A }],
      [B, { kind: 'tenant', tenantId: B }],
    ]);
    expect(jobs).toEqual([OUTBOX_DRAIN_JOB]);
  });
});

describe('users', () => {
  const usersJob = (name: string) => job(name, { zitadelUserId: 'z-1' });

  it('G6 users.sync runs in every tenant and reports any change', async () => {
    const { runner, jobs } = twoTenants();
    const syncUser = vi.fn(() => {
      const decision = resolveTenantScope();
      return Promise.resolve(decision.kind === 'tenant' && decision.tenantId === B);
    });
    const processor = new UsersProcessor({ syncUser } as never, {} as never, runner);
    expect(await processor.process(usersJob(USERS_SYNC_JOB) as never)).toEqual({ changed: true });
    expect(jobs).toEqual([USERS_SYNC_JOB]);
    expect(syncUser).toHaveBeenCalledWith('z-1');
  });

  it('G6 users lock expiry adds up every tenant', async () => {
    const { runner } = twoTenants();
    const expire = vi.fn().mockResolvedValue({ unlocked: 1, cleared: 0, postponed: 0 });
    const processor = new UsersProcessor({} as never, { expire } as never, runner);
    expect(await processor.process(usersJob(USERS_LOCK_EXPIRY_JOB) as never)).toEqual({
      unlocked: 2,
      cleared: 0,
      postponed: 0,
    });
  });

  it('G6 users reconcile runs each step in every tenant and adds up', async () => {
    const { runner } = twoTenants();
    const seen: [string, TenantScopeDecision][] = [];
    /** A fake step that records the tenant scope it ran in, then resolves `value`. */
    const step = (name: string, value?: unknown) =>
      vi.fn(() => {
        seen.push([name, resolveTenantScope()]);
        return Promise.resolve(value);
      });
    const ensureLockoutPolicies = step('ensureLockoutPolicies');
    const reconcile = step('reconcile', { scanned: 3, changed: 1 });
    const reopenUnacceptedInvitesOnce = step('reopenUnacceptedInvitesOnce');
    const processor = new UsersProcessor(
      { reconcile, reopenUnacceptedInvitesOnce } as never,
      { ensureLockoutPolicies } as never,
      runner,
    );
    expect(await processor.process(usersJob(USERS_RECONCILE_JOB) as never)).toEqual({
      scanned: 6,
      changed: 2,
    });
    const a = { kind: 'tenant', tenantId: A };
    const b = { kind: 'tenant', tenantId: B };
    expect(seen).toEqual([
      ['ensureLockoutPolicies', a],
      ['reconcile', a],
      ['reopenUnacceptedInvitesOnce', a],
      ['ensureLockoutPolicies', b],
      ['reconcile', b],
      ['reopenUnacceptedInvitesOnce', b],
    ]);
  });
});

describe('start-up readers', () => {
  it('L1 the legacy logo migration runs inside every tenant', async () => {
    const { runner, jobs } = twoTenants();
    const seen: TenantScopeDecision[] = [];
    const migrator = new LegacyLogoMigrator(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      runner,
    );
    vi.spyOn(migrator, 'run').mockImplementation(() => {
      seen.push(resolveTenantScope());
      return Promise.resolve({} as never);
    });
    migrator.onApplicationBootstrap();
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(seen).toEqual([
      { kind: 'tenant', tenantId: A },
      { kind: 'tenant', tenantId: B },
    ]);
    expect(jobs).toEqual([LEGACY_LOGO_JOB]);
  });

  it('L1 the portal login policy reconcile runs inside every tenant', async () => {
    const { runner, jobs } = twoTenants();
    const seen: TenantScopeDecision[] = [];
    const reconciler = new PortalLoginPolicyReconciler(
      {} as never,
      (() => Promise.resolve()) as never,
      {} as never,
      {} as never,
      runner,
    );
    vi.spyOn(reconciler, 'reconcile').mockImplementation(() => {
      seen.push(resolveTenantScope());
      return Promise.resolve({} as never);
    });
    reconciler.onApplicationBootstrap();
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(seen).toEqual([
      { kind: 'tenant', tenantId: A },
      { kind: 'tenant', tenantId: B },
    ]);
    expect(jobs).toEqual([PORTAL_LOGIN_POLICY_JOB]);
  });
});
