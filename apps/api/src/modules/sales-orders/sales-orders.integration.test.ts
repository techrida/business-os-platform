// Integration tests of sales orders (SalesOrdersService) on a real Postgres (Testcontainers, needs Docker in WSL).
// Real: migrations as bos_owner, queries as bos_app (so every CHECK and trigger of 0016 and 0020 runs, the
// deferred schedule-sum trigger and the one-live-order index included), SettingsService, NumberingService,
// AuditService, LedgerService, the idempotency table. Quotations are drafted by DraftingService, moved to Sent by
// raw SQL that follows 0016's transition guard and accepted by the real RecordOutcomeService, so the order is
// confirmed from what the quotation unit really writes. Faked: the request context, notify, and authz.assert
// (which still runs the real pure can() on a fake principal).
// The golden quotation here totals 5,045,450.00 (one VAT 13% line of 4,465,000.00, no discount): the sales order
// the plan's 60/20/20 and 40/60 examples are cut from.
// Every answer is parsed with the contract schema the workspace parses it with.
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/sales-orders.integration.test.ts
import Decimal from 'decimal.js';
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import {
  CreditHoldDtoSchema,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_SALES_SCHEDULE,
  OpportunityDtoSchema,
  QuotationEvidenceDtoSchema,
  SalesOrderDetailSchema,
  SalesOrderListItemSchema,
  SETTING_DEFAULTS,
  type EvidencePolicy,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type SalesOrderDetail,
  type Scope,
} from '@bos/contracts';
import {
  billingScheduleLines,
  createParty,
  documents,
  documentVersions,
  invoices,
  opportunities,
  partyAccounts,
  quotationEvidenceFiles,
  quotationVersions,
  quotations,
  salesOrderEvidence,
  salesOrderLines,
  salesOrders,
  salesOrderTaxSummary,
} from '@bos/db';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { scopeWhereFor, type AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../platform/settings/currency-enabled';
import type { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { NoteDraftingService } from '../invoices/notes/note-drafting.service';
import { InvoiceDraftingService } from '../invoices/invoice-drafting.service';
import { LedgerService } from '../ledger/ledger.service';
import { LeadLostReasonsService } from '../leads/lost-reasons.service';
import { creditPosition } from '../opportunities/credit-hold';
import { CreditHoldService } from '../opportunities/credit-hold.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { DraftingService } from '../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedOtherStaffUser,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../quotations/outcome/record-outcome.service';
import { PricingService } from '../quotations/pricing/pricing.service';
import { EVIDENCE_PDF, evidenceFixture, type EvidenceFixture } from '../evidence/evidence.fixture';
import { EvidenceSweeper } from '../evidence/evidence-sweeper';
import { SalesOrdersService } from './sales-orders.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** 20 Nov 2026 20:00 UTC is already 21 Nov in Kathmandu (BS fiscal year 2083/84). */
const NOW = new Date('2026-11-20T20:00:00Z');
/** A limit above every row this file seeds: list() without one returns DEFAULT_ROWS (25) since X-C21. */
const EVERY_ROW = 10_000;
const DECIDED_ON = '2026-11-21';
/** 4,465,000.00 + 13% VAT (580,450.00) = 5,045,450.00. */
const GOLDEN_TOTAL = '5045450.00';

type EvidenceKindName = 'contract' | 'purchase_order' | 'signed_quote';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let drafting: DraftingService;
let recorder: RecordOutcomeService;
let outcomes: QuotationOutcomeService;
let settings: SettingsService;
let opportunitiesService: OpportunitiesService;
let service: SalesOrdersService;
/** Evidence uploads through the order's evidence route, DocumentsService and the `evidence` owner policy. */
let evidence: EvidenceFixture;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: {
  scope: TxScope;
  grants: Map<Permission, Scope>;
  userId?: string | undefined;
  departmentId?: string | null;
} = {
  scope: { tenantId: '', organizationId: '' },
  grants: grantsOf('sales'),
};
/** Who calls: the quotation owner of the fixture unless a test switches to someone else. */
const callerId = () => current.userId ?? f.ownerUserId;

const principalNow = (): Principal => ({
  userId: callerId(),
  zitadelUserId: `z-${callerId()}`,
  ...current.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: current.departmentId ?? null,
  status: 'active',
  grants: current.grants,
});
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: callerId(), correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
};
const money = {
  toNprSnapshot: () => Promise.reject(new Error('MoneyService is not used for NPR quotations')),
} as unknown as MoneyService;
const notify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin0 = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin0.end();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  current.scope = scopeA;
  const audit = new AuditService(db);
  settings = new SettingsService(db);
  drafting = new DraftingService(
    db,
    new NumberingService(),
    new PricingService(money),
    authz as unknown as AuthzService,
    audit,
    caller,
    new CurrencyEnabledService(settings),
  );
  opportunitiesService = new OpportunitiesService(
    db,
    authz as unknown as AuthzService,
    audit,
    caller,
    new LeadLostReasonsService(db, audit, caller),
  );
  outcomes = new QuotationOutcomeService(
    settings,
    opportunitiesService,
    notify as unknown as NotifyService,
    audit,
    () => NOW,
  );
  recorder = new RecordOutcomeService(
    db,
    outcomes,
    authz as unknown as AuthzService,
    notify as unknown as NotifyService,
    caller,
  );
  service = new SalesOrdersService(
    db,
    settings,
    new NumberingService(),
    audit,
    new LedgerService(),
    caller,
    () => NOW,
  );
  evidence = await evidenceFixture(db, caller.current);
});

afterAll(async () => {
  await evidence?.close();
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  current.scope = scopeA;
  current.grants = grantsOf('sales');
  current.userId = undefined;
  current.departmentId = null;
});

afterEach(async () => {
  // The policy is per entity and shared by every test: put the default back.
  await setPolicy('signed_quote');
});

// ---------------------------------------------------------------------------------------- helpers

const userActor = () => ({
  kind: 'user' as const,
  id: f.ownerUserId,
  correlationId: 'test-setup',
});

async function setPolicy(policy: EvidencePolicy): Promise<void> {
  await withTx(db, scopeA, userActor(), (tx) => settings.set(tx, 'sales.evidence_policy', policy));
}

async function statusOf(promise: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        status: error.getStatus(),
        code: (error.getResponse() as { code?: unknown }).code,
      };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** A fresh opportunity of entity A (Won is terminal, so every accepted quotation needs its own). */
async function seedOpportunity(customerId: string = f.customerPartyId): Promise<string> {
  const [row] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .insert(opportunities)
      .values({
        ...scopeA,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name: 'Acme platform',
        customerId,
        ownerUserId: f.ownerUserId,
        stage: 'qualified',
      })
      .returning({ id: opportunities.id }),
  );
  return row!.id;
}

/**
 * A kernel document of entity A (or B), as an upload leaves it: only its row matters to a sales order. By default
 * a file of some other record (owner type `test_evidence`), as a confirm's evidence is; `owner` makes it another
 * kind (`evidence` of an order, a picture).
 */
async function seedDocument(
  scope: TxScope = scopeA,
  owner: { ownerType: string; ownerId: string } = {
    ownerType: 'test_evidence',
    ownerId: randomUUID(),
  },
): Promise<string> {
  const [row] = await withTx(db, scope, systemActor('test'), (tx) =>
    tx
      .insert(documents)
      .values({ ...scope, ...owner })
      .returning({ id: documents.id }),
  );
  return row!.id;
}

/** `seedDocument` whose only version the virus scan found infected (TR-Q12e). */
async function infectedDocument(owner?: { ownerType: string; ownerId: string }): Promise<string> {
  const id = await seedDocument(scopeA, owner);
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.insert(documentVersions).values({
      ...scopeA,
      documentId: id,
      version: 1,
      filename: 'evidence.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1024,
      storageKey: `${scopeA.tenantId}/${randomUUID()}`,
      status: 'infected',
    }),
  );
  return id;
}

/** A further version row of a document, as a later new version or upload would leave it; returns its id. */
async function addVersionRow(
  documentId: string,
  version: number,
  status: 'awaiting_content' | 'quarantined' | 'clean' | 'infected' | 'rejected' | 'scan_failed',
  uploadedBy: string | null = null,
): Promise<string> {
  const [row] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .insert(documentVersions)
      .values({
        ...scopeA,
        documentId,
        version,
        filename: 'later.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: EVIDENCE_PDF.length,
        storageKey: `${scopeA.tenantId}/${randomUUID()}`,
        status,
        uploadedBy,
      })
      .returning({ id: documentVersions.id }),
  );
  return row!.id;
}

/** Sets the status of one version of a document, as the scan or the type check would. */
async function setVersionStatus(
  documentId: string,
  version: number,
  status: 'infected' | 'rejected' | 'quarantined',
): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .update(documentVersions)
      .set({ status })
      .where(
        and(eq(documentVersions.documentId, documentId), eq(documentVersions.version, version)),
      ),
  );
}

async function draftQuotation(
  paymentSchedule?: { label: string; percent: string }[],
  unitPrice = '4465000.00',
  customerId?: string,
): Promise<QuotationDto> {
  const opportunityId = await seedOpportunity(customerId);
  return drafting.create(
    {
      supplyType: 'service',
      opportunityId,
      currency: 'NPR',
      issueDate: GOLDEN_ISSUE_DATE,
      validUntil: '2026-12-09',
      lines: [
        {
          description: 'Platform build',
          uom: 'lot',
          quantity: '1',
          unitPrice,
          taxCodeId: f.taxCodeVat13Id,
        },
      ],
      ...(paymentSchedule === undefined ? {} : { paymentSchedule }),
    },
    `create-${randomUUID()}`,
  );
}

const versionRow = async (id: string) => {
  const [row] = await db.select().from(quotationVersions).where(eq(quotationVersions.id, id));
  return row!;
};

/** Moves a draft along 0016's transitions to Sent (and the opportunity to quotation_sent). */
async function sendQuotation(q: QuotationDto): Promise<number> {
  const versionId = q.currentVersionId;
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.quotation_versions
             SET status = 'submitted', submitted_at = now(), version = version + 1,
                 content_sha256 = sha256('content'::bytea), snapshot_sha256 = sha256('snapshot'::bytea)
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET status = 'approved', approved_at = now(), version = version + 1
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET status = 'sent', sent_at = now(), version = version + 1
           WHERE id = ${versionId}`,
    );
    await opportunitiesService.markQuotationSent(tx, q.opportunityId);
  });
  return (await versionRow(versionId)).version;
}

/** A 5,045,450.00 quotation accepted by staff with `evidenceKinds` (default policy: a signed quote). */
async function acceptedQuotation(
  options: {
    paymentSchedule?: { label: string; percent: string }[];
    evidenceKinds?: EvidenceKindName[];
    unitPrice?: string;
    /** The customer of the deal; default the fixture's, which every test of the file shares. */
    customerId?: string;
  } = {},
): Promise<QuotationDto> {
  // Recording the outcome is Sales' work, whoever the test then acts as.
  const held = current.grants;
  current.grants = grantsOf('sales');
  const q = await draftQuotation(options.paymentSchedule, options.unitPrice, options.customerId);
  const expectedVersion = await sendQuotation(q);
  await recorder.record(
    q.id,
    q.currentVersionId,
    {
      outcome: 'accepted',
      decidedOn: DECIDED_ON,
      evidenceKinds: options.evidenceKinds ?? ['signed_quote'],
      expectedVersion,
    },
    `accept-${randomUUID()}`,
  );
  current.grants = held;
  return q;
}

/** A sent quotation accepted the way the portal accepts it: as the customer, with the typed name as a signed quote. */
async function portalAcceptedQuotation(): Promise<QuotationDto> {
  const held = current.grants;
  current.grants = grantsOf('sales');
  const q = await draftQuotation();
  await sendQuotation(q);
  const customerUser = await seedOtherStaffUser(db, f);
  await withTx(db, scopeA, { kind: 'user', id: customerUser, correlationId: 'portal' }, (tx) =>
    outcomes.accept(tx, {
      versionId: q.currentVersionId,
      quotationId: q.id,
      actorKind: 'customer_user',
      actorUserId: customerUser,
      decidedOn: DECIDED_ON,
      acceptedByName: 'Ram Thapa',
      evidenceKinds: ['signed_quote'],
    }),
  );
  current.grants = held;
  return q;
}

const confirmEvidence = (
  q: QuotationDto,
  body: { evidenceKinds: EvidenceKindName[]; evidenceDocumentIds?: string[]; comment?: string },
  key = `evidence-${randomUUID()}`,
) => recorder.confirmEvidence(q.id, q.currentVersionId, { evidenceDocumentIds: [], ...body }, key);

const confirm = (q: QuotationDto, evidenceDocumentIds: string[] = [], key = `so-${randomUUID()}`) =>
  service.confirmFromQuotation(
    { quotationVersionId: q.currentVersionId, evidenceDocumentIds },
    key,
  );

/** Runs `fn` as the Accountant, who holds `sales_order.confirm` (the Sales role does not). */
async function asAccountant<T>(fn: () => Promise<T>): Promise<T> {
  const held = current.grants;
  current.grants = grantsOf('accountant');
  try {
    return await fn();
  } finally {
    current.grants = held;
  }
}

/** A file uploaded in place on a quotation version, as the confirm dialog does. */
const uploadToVersion = (versionId: string) =>
  asAccountant(() => evidence.upload('quotation_version', versionId));

/** The answer as the workspace parses it. */
const parsed = (detail: SalesOrderDetail) => SalesOrderDetailSchema.parse(detail);

const liveOrders = (quotationId: string) =>
  db.select().from(salesOrders).where(eq(salesOrders.quotationId, quotationId));

/** The order statuses of a quotation: an accepted one has its draft (F1-Q25) until it is confirmed. */
const orderStatuses = async (quotationId: string) =>
  (await liveOrders(quotationId)).map((o) => o.status);

// ------------------------------------------------------------------------------------------ confirm

describe('SalesOrdersService.confirmFromQuotation', () => {
  it('cuts the golden 5,045,450.00 as 60/20/20 with the advance line billable at once', async () => {
    const q = await acceptedQuotation();
    const detail = parsed(await confirm(q));

    expect(detail.order).toMatchObject({
      status: 'confirmed',
      customerId: f.customerPartyId,
      quotationId: q.id,
      quotationVersionId: q.currentVersionId,
      currency: 'NPR',
      totals: {
        subtotal: '4465000.00',
        discountAmount: '0.00',
        taxableAmount: '4465000.00',
        taxAmount: '580450.00',
        total: GOLDEN_TOTAL,
      },
      npr: { amountNpr: GOLDEN_TOTAL, rate: '1' },
      version: 1,
    });
    expect(detail.order.number).toMatch(/^SO-\d{4}\/\d{2}-\d{5}$/);
    expect(detail.order.fiscalYear).toBe('2083/84');
    expect(detail.order.confirmedAt).toBe(NOW.toISOString());

    expect(detail.schedule.map((l) => l.amount)).toEqual([
      '3027270.00',
      '1009090.00',
      '1009090.00',
    ]);
    expect(detail.schedule.map((l) => l.percent)).toEqual(['60', '20', '20']);
    expect(detail.schedule.map((l) => [l.trigger, l.status])).toEqual([
      ['advance', 'billable'],
      ['milestone', 'planned'],
      ['uat', 'planned'],
    ]);
    expect(detail.schedule[0]!.billableMarkedAt).toBe(NOW.toISOString());
    expect(detail.deliveryReleased).toBe(false);

    expect(detail.lines).toEqual([
      expect.objectContaining({
        lineNo: 1,
        description: 'Platform build',
        quantity: '1.0000',
        unitPrice: '4465000.00',
        gross: '4465000.00',
        taxable: '4465000.00',
      }),
    ]);
    const tax = await db
      .select()
      .from(salesOrderTaxSummary)
      .where(eq(salesOrderTaxSummary.salesOrderId, detail.order.id));
    expect(tax).toEqual([expect.objectContaining({ base: '4465000.00', tax: '580450.00' })]);
    const lines = await db
      .select()
      .from(salesOrderLines)
      .where(eq(salesOrderLines.salesOrderId, detail.order.id));
    expect(lines).toHaveLength(1);
  });

  it('cuts a quotation payment schedule of 40/60 with the advance at 2,018,180.00', async () => {
    const q = await acceptedQuotation({
      paymentSchedule: [
        { label: 'Advance 40%', percent: '40' },
        { label: 'Balance 60%', percent: '60' },
      ],
    });
    const detail = parsed(await confirm(q));
    expect(detail.schedule.map((l) => [l.label, l.amount, l.trigger, l.status])).toEqual([
      ['Advance 40%', '2018180.00', 'advance', 'billable'],
      ['Balance 60%', '3027270.00', 'uat', 'planned'],
    ]);
  });

  it('preserves four-decimal quotation shares on the stored order and detail response', async () => {
    const q = await acceptedQuotation({
      paymentSchedule: [
        { label: 'Advance', percent: '33.3333' },
        { label: 'Delivery', percent: '33.3333' },
        { label: 'Balance', percent: '33.3334' },
      ],
    });
    const confirmed = parsed(await confirm(q));
    const reopened = parsed(await service.detail(confirmed.order.id));
    expect(reopened.schedule.map(({ percent, amount }) => [percent, amount])).toEqual([
      ['33.3333', '1681814.98'],
      ['33.3333', '1681814.98'],
      ['33.3334', '1681820.04'],
    ]);
  });

  it('answers the same order to a retry with the same key', async () => {
    const q = await acceptedQuotation();
    const body = { quotationVersionId: q.currentVersionId, evidenceDocumentIds: [] };
    const first = await service.confirmFromQuotation(body, 'same-key-1');
    const again = await service.confirmFromQuotation(body, 'same-key-1');
    expect(again).toEqual(first);
    expect(await liveOrders(q.id)).toHaveLength(1);
  });

  it('makes one order when two callers confirm at once with different keys, and when asked again', async () => {
    const q = await acceptedQuotation();
    const [a, b] = await Promise.all([confirm(q), confirm(q)]);
    expect(a.order.id).toBe(b.order.id);
    const third = await confirm(q);
    expect(third.order.id).toBe(a.order.id);

    const rows = await liveOrders(q.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.number).toBe(a.order.number);
    const lines = await db
      .select()
      .from(billingScheduleLines)
      .where(eq(billingScheduleLines.salesOrderId, a.order.id));
    expect(lines).toHaveLength(3);
  });

  it('refuses with 422 evidence_policy_unmet when a signed quote does not meet the contract policy', async () => {
    const q = await acceptedQuotation({ evidenceKinds: ['signed_quote'] });
    await setPolicy('contract');

    const failure = await statusOf(confirm(q));
    expect(failure).toEqual({ status: 422, code: 'evidence_policy_unmet' });
    expect(await orderStatuses(q.id)).toEqual(['draft']);

    // The same quotation confirms once the policy is one its evidence meets.
    await setPolicy('signed_quote');
    expect((await confirm(q)).order.status).toBe('confirmed');
  });

  it('accepts a contract under the contract policy', async () => {
    const q = await acceptedQuotation({ evidenceKinds: ['signed_quote', 'contract'] });
    await setPolicy('contract');
    expect((await confirm(q)).order.status).toBe('confirmed');
  });

  it('refuses a version that is not accepted with 409 quotation_not_accepted', async () => {
    const q = await draftQuotation();
    await sendQuotation(q);
    expect(await statusOf(confirm(q))).toEqual({ status: 409, code: 'quotation_not_accepted' });
    expect(await liveOrders(q.id)).toHaveLength(0);
  });

  it('files the named evidence documents, and refuses one of another entity with 422', async () => {
    const q = await acceptedQuotation();
    const foreign = await seedDocument(scopeB);
    expect(await statusOf(confirm(q, [foreign]))).toEqual({
      status: 422,
      code: 'invalid_evidence_document',
    });
    expect(await orderStatuses(q.id)).toEqual(['draft']);

    // FU7: uploaded in the dialog, on the quotation version being confirmed.
    const doc = await uploadToVersion(q.currentVersionId);
    const detail = parsed(await confirm(q, [doc]));
    expect(detail.evidence).toEqual([{ documentId: doc, kind: 'signed_quote' }]);
    const rows = await db
      .select()
      .from(salesOrderEvidence)
      .where(eq(salesOrderEvidence.salesOrderId, detail.order.id));
    expect(rows).toHaveLength(1);
  });

  it('refuses a second confirm naming files it did not file with 409 evidence_not_filed, and stays idempotent without them (R5 FU10)', async () => {
    const q = await acceptedQuotation();
    // Uploaded before the confirm: the version takes no uploads once its order is confirmed.
    const late = await uploadToVersion(q.currentVersionId);
    const firstKey = `fu10-${randomUUID()}`;
    const first = await confirm(q, [], firstKey);
    expect(first.order.status).toBe('confirmed');
    const evidenceRows = () =>
      db
        .select()
        .from(salesOrderEvidence)
        .where(eq(salesOrderEvidence.salesOrderId, first.order.id));
    const filedBefore = (await evidenceRows()).map((r) => r.documentId);
    expect(filedBefore).not.toContain(late);

    expect(await statusOf(confirm(q, [late]))).toEqual({ status: 409, code: 'evidence_not_filed' });
    expect((await evidenceRows()).map((r) => r.documentId)).toEqual(filedBefore);

    // No files: the same order, as before. A replay of the first key answers what it answered.
    expect((await confirm(q, [])).order.id).toBe(first.order.id);
    expect(await confirm(q, [], firstKey)).toEqual(first);
    expect(await liveOrders(q.id)).toHaveLength(1);
  });

  it('answers the order to a second confirm naming only files already filed on it, and refuses a mix (R5 FU10)', async () => {
    const q = await acceptedQuotation();
    const doc = await uploadToVersion(q.currentVersionId);
    const other = await uploadToVersion(q.currentVersionId);
    const first = await confirm(q, [doc]);

    expect(await statusOf(confirm(q, [doc, other]))).toEqual({
      status: 409,
      code: 'evidence_not_filed',
    });
    const again = await confirm(q, [doc]);
    expect(again.order.id).toBe(first.order.id);
    expect(parsed(again).evidence).toEqual([{ documentId: doc, kind: 'signed_quote' }]);
  });

  it('offers the confirm picker only quotations without a confirmed order, the draft one from acceptance included', async () => {
    const waiting = await acceptedQuotation();
    const confirmed = await acceptedQuotation();
    await confirm(confirmed);
    expect(await orderStatuses(waiting.id)).toEqual(['draft']);
    const ids = async (withoutConfirmedOrder: boolean) =>
      (
        await asAccountant(() =>
          drafting.list({ status: ['accepted'], withoutConfirmedOrder, limit: 200, offset: 0 }),
        )
      ).rows.map((r) => r.id);

    const picker = await ids(true);
    expect(picker).toContain(waiting.id);
    expect(picker).not.toContain(confirmed.id);
    expect(await ids(false)).toEqual(expect.arrayContaining([waiting.id, confirmed.id]));
  });

  it('refuses an evidence file the scan found infected with 409 document_infected and leaves the order a draft (TR-Q12e)', async () => {
    const q = await acceptedQuotation();
    expect(
      await statusOf(
        confirm(q, [
          await infectedDocument({ ownerType: 'evidence', ownerId: q.currentVersionId }),
        ]),
      ),
    ).toEqual({
      status: 409,
      code: 'document_infected',
    });
    expect(await orderStatuses(q.id)).toEqual(['draft']);
  });

  // FU7: the confirm files only evidence uploaded to the quotation version it confirms. A file of another version,
  // another record, another entity or an older owner type is that owner's own: filed here, Mark billable would take
  // it as this order's evidence. Each refusal has a twin below that confirms with the right file.
  it.each<[string, () => Promise<string>]>([
    [
      "evidence uploaded to another quotation's version",
      async () => {
        const other = await acceptedQuotation();
        return uploadToVersion(other.currentVersionId);
      },
    ],
    [
      'evidence uploaded to another order',
      async () => {
        const other = await confirm(await acceptedQuotation());
        current.grants = grantsOf('accountant');
        try {
          return await evidence.upload('sales_order', other.order.id);
        } finally {
          current.grants = grantsOf('sales');
        }
      },
    ],
    [
      "a vendor bill's or an RFQ's evidence",
      () => seedDocument(scopeA, { ownerType: 'evidence', ownerId: randomUUID() }),
    ],
    ['a file of an older owner type', () => seedDocument()],
    ['a picture', () => seedDocument(scopeA, { ownerType: 'user_avatar', ownerId: randomUUID() })],
  ])(
    'refuses %s with 422 invalid_evidence_document and leaves the order a draft',
    async (_label, docOf) => {
      const q = await acceptedQuotation();
      const foreign = await docOf();
      const refused = await confirm(q, [foreign]).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused).toBeInstanceOf(HttpException);
      expect((refused as HttpException).getStatus()).toBe(422);
      expect((refused as HttpException).getResponse()).toMatchObject({
        code: 'invalid_evidence_document',
        message: expect.not.stringMatching(/[0-9a-f]{8}-[0-9a-f]{4}-/) as string,
      });
      expect(await orderStatuses(q.id)).toEqual(['draft']);

      // The twin: the same confirm with a file uploaded to this version goes through and files it.
      const own = await uploadToVersion(q.currentVersionId);
      const detail = parsed(await confirm(q, [own]));
      expect(detail.evidence).toEqual([{ documentId: own, kind: 'signed_quote' }]);
    },
  );

  it('refuses an evidence file whose upload never finished, and confirms once the bytes are in', async () => {
    const q = await acceptedQuotation();
    const reserved = await asAccountant(() =>
      evidence.service.create('quotation_version', q.currentVersionId, {
        filename: 'po.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: EVIDENCE_PDF.length,
      }),
    );
    const refused = await confirm(q, [reserved.documentId]).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(HttpException);
    expect((refused as HttpException).getStatus()).toBe(422);
    expect((refused as HttpException).getResponse()).toMatchObject({
      code: 'invalid_evidence_document',
      message: expect.stringContaining('not finished uploading') as string,
    });
    expect(await orderStatuses(q.id)).toEqual(['draft']);

    await asAccountant(() =>
      evidence.service.receive(
        'quotation_version',
        q.currentVersionId,
        reserved.documentId,
        reserved.versionId,
        Readable.from(EVIDENCE_PDF),
        EVIDENCE_PDF.length,
      ),
    );
    const detail = parsed(await confirm(q, [reserved.documentId]));
    expect(detail.evidence).toEqual([{ documentId: reserved.documentId, kind: 'signed_quote' }]);
  });

  it("refuses evidence of another entity's version: the other entity's upload route finds no such version", async () => {
    const q = await acceptedQuotation();
    current.scope = scopeB;
    try {
      const refused = await uploadToVersion(q.currentVersionId).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(refused).toMatchObject({ status: 404 });
    } finally {
      current.scope = scopeA;
    }
  });

  it('takes no evidence upload for a quotation version once its order is confirmed or before it is sent', async () => {
    const draft = await draftQuotation();
    const notSent = await uploadToVersion(draft.currentVersionId).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(notSent).toMatchObject({ status: 409 });
    // C28: a sent version takes evidence (the customer uploads before accepting).
    await sendQuotation(draft);
    await expect(uploadToVersion(draft.currentVersionId)).resolves.toBeTruthy();

    const q = await acceptedQuotation();
    const own = await uploadToVersion(q.currentVersionId);
    await confirm(q, [own]);
    const late = await uploadToVersion(q.currentVersionId).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(late).toMatchObject({ status: 409 });
  });

  it('lets a custom role holding only the confirm grant poll the scan status of the file it uploaded', async () => {
    const q = await acceptedQuotation();
    current.grants = new Map<Permission, Scope>([['sales_order.confirm', 'all']]);
    expect(principalNow().grants.has('documents.read')).toBe(false);
    const doc = await evidence.upload('quotation_version', q.currentVersionId);
    const polled = await evidence.service.read('quotation_version', q.currentVersionId, doc);
    expect(polled).toMatchObject({ id: doc, ownerType: 'evidence', ownerId: q.currentVersionId });
    expect(polled.versions[0]).toMatchObject({ status: 'quarantined' });
    // Without the grant the same poll is refused.
    current.grants = new Map<Permission, Scope>();
    await expect(
      evidence.service.read('quotation_version', q.currentVersionId, doc),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('does not let the upload route of a quotation version reach an order, a bill or an RFQ', async () => {
    const detail = await confirm(await acceptedQuotation());
    const refused = await asAccountant(() =>
      evidence.service.create('quotation_version', detail.order.id, {
        filename: 'po.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 10,
      }),
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toMatchObject({ status: 404 });
  });

  it("refuses another record's evidence, and files the rest of the acceptance evidence", async () => {
    const q = await portalAcceptedQuotation();
    const foreign = await seedDocument(scopeA, { ownerType: 'evidence', ownerId: randomUUID() });
    const legacy = await seedDocument();
    expect(
      await statusOf(
        confirmEvidence(q, {
          evidenceKinds: ['signed_quote'],
          evidenceDocumentIds: [foreign, legacy],
        }),
      ),
    ).toEqual({ status: 409, code: 'evidence_version_mismatch' });
    expect(await recorder.evidence(q.id, q.currentVersionId)).toMatchObject({ status: 'pending' });
    await confirmEvidence(q, { evidenceKinds: ['signed_quote'], evidenceDocumentIds: [legacy] });
    const detail = parsed(await confirm(q));
    expect(detail.evidence).toEqual([{ documentId: legacy, kind: 'signed_quote' }]);
  });

  it('takes consecutive SO numbers for consecutive orders', async () => {
    const first = await confirm(await acceptedQuotation());
    const second = await confirm(await acceptedQuotation());
    const seq = (n: string | null) => Number(n!.split('-').pop());
    expect(seq(second.order.number)).toBe(seq(first.order.number) + 1);
  });
});

// ------------------------------------------------------------------------------------ list and detail

describe('draft sales order on acceptance (F1-Q25)', () => {
  const auditActions = async (entityId: string) =>
    (
      await ownerPool.query<{ action: string; after: Record<string, unknown> }>(
        'SELECT action, after FROM audit.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id',
        [entityId],
      )
    ).rows;

  it('drafts the order when the quotation is accepted, and the Accountant confirms that same order', async () => {
    const q = await acceptedQuotation();
    const [draftRow] = await liveOrders(q.id);
    expect(draftRow).toMatchObject({
      status: 'draft',
      number: null,
      quotationVersionId: q.currentVersionId,
      total: GOLDEN_TOTAL,
      createdBy: null,
    });
    const draftLines = await db
      .select()
      .from(billingScheduleLines)
      .where(eq(billingScheduleLines.salesOrderId, draftRow!.id));
    // Nothing is billable before the Accountant confirms, not even the advance.
    expect(draftLines.map((l) => l.status)).toEqual(['planned', 'planned', 'planned']);
    expect((await auditActions(draftRow!.id)).map((a) => a.action)).toContain(
      'sales_order.drafted',
    );

    // The quotation's owner (Sales, own) reads the draft; nothing blocks it, but Sales cannot confirm.
    const asOwner = parsed(await service.detail(draftRow!.id));
    expect(asOwner.order).toMatchObject({ status: 'draft', number: null, confirmedAt: null });
    expect(asOwner.draft).toMatchObject({
      evidenceStatus: 'confirmed',
      policy: 'signed_quote',
      missing: [],
      blocker: null,
    });
    expect(asOwner.can?.confirm).toBe(false);
    const listed = (await service.list({ status: ['draft'] })).rows.map((r) =>
      SalesOrderListItemSchema.parse(r),
    );
    expect(listed.map((r) => r.id)).toContain(draftRow!.id);

    current.grants = grantsOf('accountant');
    current.userId = await seedOtherStaffUser(db, f);
    expect(parsed(await service.detail(draftRow!.id)).can?.confirm).toBe(true);
    const confirmed = parsed(await confirm(q));
    expect(confirmed.order).toMatchObject({ id: draftRow!.id, status: 'confirmed', version: 1 });
    expect(confirmed.order.number).toMatch(/^SO-\d{4}\/\d{2}-\d{5}$/);
    expect(confirmed.draft).toBeNull();
    expect(confirmed.schedule.map((l) => l.status)).toEqual(['billable', 'planned', 'planned']);
    const [after] = await liveOrders(q.id);
    // Whoever confirms a drafted order becomes its creator, as when the order was made at confirm.
    expect(after).toMatchObject({ createdBy: current.userId, confirmedBy: current.userId });
    expect(await liveOrders(q.id)).toHaveLength(1);
  });

  it('makes one draft when two people record the acceptance at once, and none again on a replay', async () => {
    const q = await draftQuotation();
    const expectedVersion = await sendQuotation(q);
    const record = (key: string) =>
      recorder.record(
        q.id,
        q.currentVersionId,
        {
          outcome: 'accepted',
          decidedOn: DECIDED_ON,
          evidenceKinds: ['signed_quote'],
          expectedVersion,
        },
        key,
      );
    const results = await Promise.allSettled([record('race-a'), record('race-b')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await record(results[0].status === 'fulfilled' ? 'race-a' : 'race-b');
    expect(await orderStatuses(q.id)).toEqual(['draft']);
  });

  it('keeps the acceptance when the order cannot be drafted, audits why and tells the owner', async () => {
    notify.notifyUser.mockClear();
    // 0.01 + 13% VAT is 0.01: the 60/20/20 default schedule would bill 0.00 twice.
    const q = await draftQuotation(undefined, '0.01');
    const expectedVersion = await sendQuotation(q);
    await recorder.record(
      q.id,
      q.currentVersionId,
      {
        outcome: 'accepted',
        decidedOn: DECIDED_ON,
        evidenceKinds: ['signed_quote'],
        expectedVersion,
      },
      `accept-${randomUUID()}`,
    );
    expect((await versionRow(q.currentVersionId)).status).toBe('accepted');
    expect(await liveOrders(q.id)).toHaveLength(0);
    const refused = (await auditActions(q.id)).find(
      (a) => a.action === 'sales_order.draft_refused',
    );
    expect(refused?.after).toMatchObject({
      versionId: q.currentVersionId,
      code: 'invalid_payment_schedule',
    });
    expect(notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: f.ownerUserId,
        dedupeKey: `sales_order.draft_refused:${q.currentVersionId}`,
      }),
    );
    // The manual route answers the same refusal until the schedule is fixed.
    current.grants = grantsOf('accountant');
    expect(await statusOf(confirm(q))).toEqual({ status: 422, code: 'invalid_payment_schedule' });
  });

  it('drafts a portal acceptance its quotation owner can read, blocked until staff confirm the evidence', async () => {
    const q = await portalAcceptedQuotation();
    const [draftRow] = await liveOrders(q.id);
    expect(draftRow).toMatchObject({ status: 'draft', createdBy: null });

    // Sales reads at `own`: the order reaches its quotation's owner (U20a2-Q1), list and detail alike.
    expect((await service.list({})).rows.map((r) => r.id)).toContain(draftRow!.id);
    expect(parsed(await service.detail(draftRow!.id)).draft).toMatchObject({
      evidenceStatus: 'pending',
      blocker: 'evidence_not_confirmed',
    });

    current.grants = grantsOf('accountant');
    expect(parsed(await service.detail(draftRow!.id)).can?.confirm).toBe(false);
    current.grants = grantsOf('sales');
    await confirmEvidence(q, { evidenceKinds: ['signed_quote'] });
    current.grants = grantsOf('accountant');
    const ready = parsed(await service.detail(draftRow!.id));
    expect(ready.draft?.blocker).toBeNull();
    expect(ready.can?.confirm).toBe(true);
    expect((await confirm(q)).order.id).toBe(draftRow!.id);
  });
});

describe('evidence confirmation before the order (F1-Q28)', () => {
  it('refuses a file uploaded as the evidence of another record when confirming evidence (409 evidence_version_mismatch)', async () => {
    await setPolicy('contract');
    const q = await portalAcceptedQuotation();
    const foreign = await seedDocument(scopeA, { ownerType: 'evidence', ownerId: randomUUID() });

    expect(
      await statusOf(
        confirmEvidence(q, { evidenceKinds: ['contract'], evidenceDocumentIds: [foreign] }),
      ),
    ).toEqual({ status: 409, code: 'evidence_version_mismatch' });
    expect(await recorder.evidence(q.id, q.currentVersionId)).toMatchObject({ status: 'pending' });

    const own = await seedDocument(scopeA, {
      ownerType: 'evidence',
      ownerId: q.currentVersionId,
    });
    const other = await seedDocument();
    expect(
      await confirmEvidence(q, {
        evidenceKinds: ['contract'],
        evidenceDocumentIds: [own, other],
      }),
    ).toMatchObject({ status: 'confirmed' });
  });

  it('holds a portal acceptance until staff confirm evidence that meets the policy, then confirms the order on it', async () => {
    await setPolicy('contract');
    const q = await portalAcceptedQuotation();

    expect(await statusOf(confirm(q))).toEqual({ status: 422, code: 'evidence_not_confirmed' });
    const pending = QuotationEvidenceDtoSchema.parse(
      await recorder.evidence(q.id, q.currentVersionId),
    );
    expect(pending).toMatchObject({
      status: 'pending',
      policy: 'contract',
      missing: ['contract'],
      acceptance: { actorKind: 'customer_user', acceptedByName: 'Ram Thapa' },
      confirmation: null,
      can: { confirm: true },
    });

    expect(await statusOf(confirmEvidence(q, { evidenceKinds: ['signed_quote'] }))).toEqual({
      status: 422,
      code: 'evidence_policy_unmet',
    });
    const foreign = await seedDocument(scopeB);
    expect(
      await statusOf(
        confirmEvidence(q, { evidenceKinds: ['contract'], evidenceDocumentIds: [foreign] }),
      ),
    ).toEqual({ status: 422, code: 'invalid_evidence_document' });

    const contract = await seedDocument();
    const key = `evidence-${randomUUID()}`;
    const body = {
      evidenceKinds: ['contract'] as EvidenceKindName[],
      evidenceDocumentIds: [contract],
    };
    const confirmed = QuotationEvidenceDtoSchema.parse(await confirmEvidence(q, body, key));
    expect(confirmed).toMatchObject({
      status: 'confirmed',
      missing: [],
      confirmation: { evidenceKinds: ['contract'], evidenceDocumentIds: [contract] },
      can: { confirm: false },
    });
    expect(confirmed.confirmation?.confirmedBy).toBe(f.ownerUserId);
    // A retry replays; a second confirmation is refused.
    expect(await confirmEvidence(q, body, key)).toEqual(confirmed);
    expect(await statusOf(confirmEvidence(q, body))).toEqual({
      status: 409,
      code: 'evidence_already_confirmed',
    });
    // The same reader sees what they confirmed.
    expect((await recorder.evidence(q.id, q.currentVersionId)).status).toBe('confirmed');

    current.grants = grantsOf('accountant');
    const order = parsed(await confirm(q));
    expect(order.order.status).toBe('confirmed');
    expect(order.evidence).toEqual([{ documentId: contract, kind: 'contract' }]);
  });

  it('refuses to confirm evidence that names an infected file, and refuses the order once a recorded file turns infected (TR-Q12e)', async () => {
    await setPolicy('contract');
    const q = await portalAcceptedQuotation();
    expect(
      await statusOf(
        confirmEvidence(q, {
          evidenceKinds: ['contract'],
          evidenceDocumentIds: [await infectedDocument()],
        }),
      ),
    ).toEqual({ status: 409, code: 'document_infected' });

    // A file that was clean (or still scanning) when staff confirmed it is found infected afterwards.
    const contract = await seedDocument();
    await confirmEvidence(q, { evidenceKinds: ['contract'], evidenceDocumentIds: [contract] });
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.insert(documentVersions).values({
        ...scopeA,
        documentId: contract,
        version: 1,
        filename: 'contract.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
        storageKey: `${scopeA.tenantId}/${randomUUID()}`,
        status: 'infected',
      }),
    );
    current.grants = grantsOf('accountant');
    expect(await statusOf(confirm(q))).toEqual({ status: 409, code: 'document_infected' });
    expect(await orderStatuses(q.id)).toEqual(['draft']);
  });

  it('counts a staff entry as confirmed, and hides the evidence from a caller who cannot read the quotation', async () => {
    const q = await acceptedQuotation();
    const evidence = await recorder.evidence(q.id, q.currentVersionId);
    expect(evidence).toMatchObject({
      status: 'confirmed',
      confirmation: null,
      acceptance: { actorKind: 'staff' },
      can: { confirm: false },
    });
    expect(await statusOf(confirmEvidence(q, { evidenceKinds: ['signed_quote'] }))).toEqual({
      status: 409,
      code: 'evidence_already_confirmed',
    });

    current.userId = await seedOtherStaffUser(db, f);
    expect(await statusOf(recorder.evidence(q.id, q.currentVersionId))).toEqual({
      status: 404,
      code: 'not_found',
    });
    expect(await statusOf(confirmEvidence(q, { evidenceKinds: ['signed_quote'] }))).toEqual({
      status: 404,
      code: 'not_found',
    });
  });
});

describe('SalesOrdersService.list and detail', () => {
  it('lists the order with its customer name, filters by status and customer, and parses as the UI does', async () => {
    const quote = await acceptedQuotation();
    const detail = await confirm(quote);
    const [quoteRow] = await db.select().from(quotations).where(eq(quotations.id, quote.id));
    const all = (await service.list({})).rows.map((i) => SalesOrderListItemSchema.parse(i));
    expect(all.find((i) => i.id === detail.order.id)).toEqual({
      id: detail.order.id,
      number: detail.order.number,
      customerId: f.customerPartyId,
      customerName: 'Acme Pvt. Ltd.',
      quotationNumber: quoteRow?.number,
      status: 'confirmed',
      billingMode: 'schedule',
      currency: 'NPR',
      total: GOLDEN_TOTAL,
      confirmedAt: NOW.toISOString(),
    });
    expect((await service.list({ status: ['cancelled'] })).rows).toEqual([]);
    const byCustomer = await service.list({ customerId: [f.customerPartyId] });
    expect(byCustomer.rows.map((i) => i.id)).toContain(detail.order.id);
    expect((await service.list({ customerId: [randomUUID()] })).rows).toEqual([]);
  });

  it('uses the source quotation owner for Sales reads and hides other, unassigned and cross-tenant orders', async () => {
    const ownQuote = await acceptedQuotation();
    const otherQuote = await acceptedQuotation();
    const unassignedQuote = await acceptedQuotation();
    const own = await confirm(ownQuote);
    const otherOwner = await seedOtherStaffUser(db, f);
    // Someone else confirms the other two, as an accountant would: the salesperson neither created those orders
    // nor (below) owns their quotations.
    current.userId = otherOwner;
    const other = await confirm(otherQuote);
    const unassigned = await confirm(unassignedQuote);
    current.userId = undefined;

    await withTx(db, scopeA, userActor(), async (tx) => {
      await tx
        .update(quotations)
        .set({ ownerUserId: otherOwner })
        .where(eq(quotations.id, otherQuote.id));
      await tx
        .update(quotations)
        .set({ ownerUserId: null })
        .where(eq(quotations.id, unassignedQuote.id));
    });

    const listed = (await service.list({})).rows.map((item) => item.id);
    expect(listed).toContain(own.order.id);
    expect(listed).not.toContain(other.order.id);
    expect(listed).not.toContain(unassigned.order.id);
    expect((await service.list({ quotationVersionId: otherQuote.currentVersionId })).rows).toEqual(
      [],
    );
    expect(
      (await service.list({ quotationVersionId: ownQuote.currentVersionId })).rows,
    ).toMatchObject([{ id: own.order.id }]);
    expect((await service.detail(own.order.id)).order.id).toBe(own.order.id);
    for (const { order } of [other, unassigned]) {
      expect(await statusOf(service.detail(order.id))).toEqual({ status: 404, code: 'not_found' });
    }

    const outside = await seedQuotationFixture(db);
    current.scope = { tenantId: outside.tenantId, organizationId: outside.entityId };
    expect(await statusOf(service.detail(own.order.id))).toEqual({
      status: 404,
      code: 'not_found',
    });
    expect(await service.list({})).toEqual({ rows: [], total: 0 });

    current.scope = scopeA;
    current.grants = grantsOf('finance');
    expect((await service.detail(other.order.id)).order.id).toBe(other.order.id);
  });

  it('answers 404 to a read of another entity, and an empty list there', async () => {
    const detail = await confirm(await acceptedQuotation());
    current.scope = scopeB;
    expect(await statusOf(service.detail(detail.order.id))).toEqual({
      status: 404,
      code: 'not_found',
    });
    expect(await service.list({})).toEqual({ rows: [], total: 0 });
    current.scope = scopeA;
    expect((await service.detail(detail.order.id)).order.id).toBe(detail.order.id);
  });

  it('pages in a stable order with the total of all matches, and a limit above the total returns every match', async () => {
    const made = [
      await confirm(await acceptedQuotation()),
      await confirm(await acceptedQuotation()),
    ];
    made.push(await confirm(await acceptedQuotation()));
    const everything = await service.list({ limit: EVERY_ROW });
    expect(everything.total).toBe(everything.rows.length);
    expect(everything.total).toBeGreaterThanOrEqual(3);
    const ids = everything.rows.map((r) => r.id);

    const first = await service.list({ limit: 2, offset: 0 });
    const second = await service.list({ limit: 2, offset: 2 });
    expect(first.rows).toHaveLength(2);
    expect(first.total).toBe(everything.total);
    expect(second.total).toBe(everything.total);
    expect([...first.rows, ...second.rows].map((r) => r.id)).toEqual(
      ids.slice(0, 2 + second.rows.length),
    );
    // Past the last row there is nothing, and the total is still right.
    const past = await service.list({ limit: 2, offset: everything.total + 10 });
    expect(past).toEqual({ rows: [], total: everything.total });
    for (const { order } of made) expect(ids).toContain(order.id);
  });

  it('filters by several statuses and several customers at once, and a filter matching nothing totals 0', async () => {
    const detail = await confirm(await acceptedQuotation());
    const byStatus = await service.list({ status: ['cancelled', 'confirmed'] });
    expect(byStatus.rows.map((r) => r.id)).toContain(detail.order.id);
    expect(byStatus.rows.every((r) => r.status === 'confirmed')).toBe(true);
    const byCustomers = await service.list({ customerId: [randomUUID(), f.customerPartyId] });
    expect(byCustomers.rows.map((r) => r.id)).toContain(detail.order.id);
    const none = await service.list({ status: ['cancelled'], customerId: [f.customerPartyId] });
    expect(none).toEqual({ rows: [], total: 0 });
  });

  it('searches the order number, the customer name and the quotation number', async () => {
    const q = await acceptedQuotation();
    const detail = await confirm(q);
    const idsFor = async (text: string) => (await service.list({ q: text })).rows.map((r) => r.id);
    expect(await idsFor(detail.order.number!)).toContain(detail.order.id);
    expect(await idsFor('acme pvt')).toContain(detail.order.id);
    // A number search can also bring close numbers; the exact hit is first.
    expect((await idsFor(q.number))[0]).toBe(detail.order.id);
    const paged = await service.list({ q: q.number, limit: 1 });
    expect(paged.rows).toHaveLength(1);
    expect(paged.total).toBe((await service.list({ q: q.number })).total);
  });

  it("finds a close match for a typo ('Acmee') inside the entity only", async () => {
    const detail = await confirm(await acceptedQuotation());
    const typo = await service.list({ q: 'Acmee', limit: EVERY_ROW });
    expect(typo.rows.map((r) => r.id)).toContain(detail.order.id);
    expect(typo.total).toBe(typo.rows.length);
    // The fuzzy step carries the same scope: entity B sees none of entity A's orders.
    current.scope = scopeB;
    expect(await service.list({ q: 'Acmee' })).toEqual({ rows: [], total: 0 });
  });

  it("never widens the Sales own-scope: a matching filter, search or page does not reveal another owner's order", async () => {
    const mine = await acceptedQuotation();
    const theirs = await acceptedQuotation();
    const own = await confirm(mine);
    const otherOwner = await seedOtherStaffUser(db, f);
    await withTx(db, scopeA, userActor(), (tx) =>
      tx.update(quotations).set({ ownerUserId: otherOwner }).where(eq(quotations.id, theirs.id)),
    );
    // Confirming an order makes it the confirmer's own, so the other owner confirms theirs.
    current.userId = otherOwner;
    const other = await confirm(theirs);
    current.userId = undefined;

    const filters = [
      { customerId: [f.customerPartyId] },
      { status: ['confirmed' as const] },
      { q: theirs.number },
      { q: 'Acme' },
      { q: 'Acmee' },
    ];
    for (const filter of filters) {
      const { rows, total } = await service.list({ ...filter, limit: EVERY_ROW });
      expect(
        rows.map((r) => r.id),
        JSON.stringify(filter),
      ).not.toContain(other.order.id);
      expect(total, JSON.stringify(filter)).toBe(rows.length);
    }
    // Close numbers may show up in fuzzy mode, but never an order the owner may not read.
    expect((await service.list({ q: mine.number })).rows[0]?.id).toBe(own.order.id);
    const summary = await service.summary({ q: theirs.number });
    const visible = await service.list({ q: theirs.number });
    expect(summary.total).toBe(visible.total);

    // Finance reads every order of the entity, so the same search finds it.
    current.grants = grantsOf('finance');
    expect((await service.list({ q: theirs.number })).rows[0]?.id).toBe(other.order.id);
  });

  it('summarises per status for the same visibility, ignoring status and honouring q and customer', async () => {
    const q = await acceptedQuotation();
    const detail = await confirm(q);
    const all = await service.summary({});
    const list = await service.list({ limit: EVERY_ROW });
    expect(all.total).toBe(list.total);
    expect(Object.keys(all.byStatus).sort()).toEqual([
      'cancelled',
      'completed',
      'confirmed',
      'draft',
    ]);
    expect(Object.values(all.byStatus).reduce((a, b) => a + b, 0)).toBe(all.total);
    expect(all.byStatus.confirmed).toBe(list.rows.filter((r) => r.status === 'confirmed').length);

    // The same q gives the same match set as the list, close matches included.
    for (const text of [q.number, 'Acme', 'Acmee']) {
      const counted = await service.summary({ q: text, customerId: [f.customerPartyId] });
      const listed = await service.list({ q: text, customerId: [f.customerPartyId] });
      expect(counted.total, text).toBe(listed.total);
      expect(
        Object.values(counted.byStatus).reduce((a, b) => a + b, 0),
        text,
      ).toBe(counted.total);
    }
    expect(await service.summary({ customerId: [randomUUID()] })).toEqual({
      total: 0,
      byStatus: { draft: 0, confirmed: 0, completed: 0, cancelled: 0 },
    });
    // Another entity counts none of A's orders.
    current.scope = scopeB;
    expect((await service.summary({ q: detail.order.number! })).total).toBe(0);
  });

  it('answers 404 to confirming a version of another entity', async () => {
    const q = await acceptedQuotation();
    current.scope = scopeB;
    expect(await statusOf(confirm(q))).toEqual({ status: 404, code: 'not_found' });
    current.scope = scopeA;
    expect(await orderStatuses(q.id)).toEqual(['draft']);
  });
});

// ------------------------------------------------------------------------------------ mark billable

describe('SalesOrdersService.markBillable', () => {
  // Marking is the Accountant's (sales_order.mark_billable); Sales holds no such grant.
  beforeEach(() => {
    current.grants = grantsOf('accountant');
  });

  const mark = (
    detail: SalesOrderDetail,
    lineIndex: number,
    body: { evidenceDocumentId?: string; expectedVersion?: number } = {},
    key = `mark-${randomUUID()}`,
  ) =>
    service.markBillable(
      detail.order.id,
      detail.schedule[lineIndex]!.id,
      { expectedVersion: detail.order.version, ...body },
      key,
    );

  it('needs evidence on a milestone line: 422 without it, then billable with it', async () => {
    const detail = await confirm(await acceptedQuotation());
    expect(await statusOf(mark(detail, 1))).toEqual({ status: 422, code: 'evidence_required' });
    const unchanged = await service.detail(detail.order.id);
    expect(unchanged.schedule[1]!.status).toBe('planned');
    expect(unchanged.order.version).toBe(1);

    // Uploaded in place on the order by the Accountant, who holds no documents.upload.
    expect(principalNow().grants.has('documents.upload')).toBe(false);
    const doc = await evidence.upload('sales_order', detail.order.id);
    const after = parsed(await mark(detail, 1, { evidenceDocumentId: doc }));
    expect(after.schedule[1]).toMatchObject({
      status: 'billable',
      billableEvidenceDocumentId: doc,
      billableMarkedAt: NOW.toISOString(),
    });
    expect(after.schedule[2]!.status).toBe('planned');
    expect(after.order.version).toBe(2);
  });

  // FU7: the confirm dialog's upload belongs to the quotation version; the order it filed it under still takes it as
  // a line's evidence (the Mark billable dialog lists the order's filed evidence).
  it('marks a line billable with the evidence uploaded in the confirm dialog, picked from the order list', async () => {
    const q = await acceptedQuotation();
    const filed = await uploadToVersion(q.currentVersionId);
    const detail = await confirm(q, [filed]);
    current.grants = grantsOf('accountant');
    const after = parsed(await mark(detail, 1, { evidenceDocumentId: filed }));
    expect(after.schedule[1]).toMatchObject({
      status: 'billable',
      billableEvidenceDocumentId: filed,
    });
  });

  it("refuses a confirm file as a line's evidence once its scan failed after it was filed", async () => {
    const q = await acceptedQuotation();
    const filed = await uploadToVersion(q.currentVersionId);
    const detail = await confirm(q, [filed]);
    await addVersionRow(filed, 2, 'scan_failed');
    current.grants = grantsOf('accountant');
    expect(await statusOf(mark(detail, 1, { evidenceDocumentId: filed }))).toEqual({
      status: 422,
      code: 'invalid_evidence_document',
    });
  });

  it("still refuses another quotation version's evidence as a line's evidence", async () => {
    const other = await acceptedQuotation();
    const foreign = await uploadToVersion(other.currentVersionId);
    const q = await acceptedQuotation();
    const detail = await confirm(q);
    current.grants = grantsOf('accountant');
    expect(await statusOf(mark(detail, 1, { evidenceDocumentId: foreign }))).toEqual({
      status: 422,
      code: 'invalid_evidence_document',
    });
  });

  it('refuses a stale order version with 409, a foreign document with 422 and a line already billable with 409', async () => {
    const detail = await confirm(await acceptedQuotation());
    const doc = await evidence.upload('sales_order', detail.order.id);
    await mark(detail, 1, { evidenceDocumentId: doc });

    // Version 1 was current when `detail` was read; the first mark moved the order to 2.
    expect((await statusOf(mark(detail, 2, { evidenceDocumentId: doc }))).status).toBe(409);
    const foreign = await seedDocument(scopeB);
    expect(
      await statusOf(mark(detail, 2, { evidenceDocumentId: foreign, expectedVersion: 2 })),
    ).toEqual({ status: 422, code: 'invalid_evidence_document' });
    expect(
      await statusOf(
        mark(detail, 2, {
          evidenceDocumentId: await infectedDocument({
            ownerType: 'evidence',
            ownerId: detail.order.id,
          }),
          expectedVersion: 2,
        }),
      ),
    ).toEqual({ status: 409, code: 'document_infected' });
    expect(
      await statusOf(mark(detail, 1, { evidenceDocumentId: doc, expectedVersion: 2 })),
    ).toEqual({ status: 409, code: 'schedule_line_not_planned' });
    // The advance line is billable since confirm.
    expect(await statusOf(mark(detail, 0, { expectedVersion: 2 }))).toEqual({
      status: 409,
      code: 'schedule_line_not_planned',
    });
  });

  it('replays an answered command with the same key and makes one change', async () => {
    const detail = await confirm(await acceptedQuotation());
    const doc = await evidence.upload('sales_order', detail.order.id);
    const body = { evidenceDocumentId: doc, expectedVersion: 1 };
    const lineId = detail.schedule[1]!.id;
    const first = await service.markBillable(detail.order.id, lineId, body, 'mark-same-key');
    const again = await service.markBillable(detail.order.id, lineId, body, 'mark-same-key');
    expect(again).toEqual(first);
    expect((await service.detail(detail.order.id)).order.version).toBe(2);
  });

  it('answers 404 outside the entity and for a line of another order', async () => {
    const detail = await confirm(await acceptedQuotation());
    const other = await confirm(await acceptedQuotation());
    const doc = await evidence.upload('sales_order', detail.order.id);
    expect(
      await statusOf(
        service.markBillable(
          detail.order.id,
          other.schedule[1]!.id,
          { evidenceDocumentId: doc, expectedVersion: 1 },
          `mark-${randomUUID()}`,
        ),
      ),
    ).toEqual({ status: 404, code: 'not_found' });

    current.scope = scopeB;
    expect(await statusOf(mark(detail, 1, { evidenceDocumentId: doc }))).toEqual({
      status: 404,
      code: 'not_found',
    });
    current.scope = scopeA;
    expect((await service.detail(detail.order.id)).schedule[1]!.status).toBe('planned');
  });

  // Round 5 P2: the evidence is a file uploaded to this order, or one already filed as its evidence.
  it.each<[string, (orderId: string, otherOrderId: string) => Promise<string>]>([
    ['a file of another record (any live document of the entity)', () => seedDocument()],
    [
      'evidence uploaded to another order',
      (_id, otherId) => evidence.upload('sales_order', otherId),
    ],
    [
      'a picture (a profile picture)',
      () => seedDocument(scopeA, { ownerType: 'user_avatar', ownerId: callerId() }),
    ],
    [
      'a payment proof',
      () => seedDocument(scopeA, { ownerType: 'payment_intake', ownerId: f.customerPartyId }),
    ],
    [
      'removed evidence of this order',
      async (id) => {
        const doc = await evidence.upload('sales_order', id);
        await withTx(db, scopeA, systemActor('test'), (tx) =>
          tx.update(documents).set({ removedAt: NOW }).where(eq(documents.id, doc)),
        );
        return doc;
      },
    ],
  ])(
    'refuses %s with 422 invalid_evidence_document and leaves the line planned',
    async (_label, docOf) => {
      const detail = await confirm(await acceptedQuotation());
      const other = await confirm(await acceptedQuotation());
      const doc = await docOf(detail.order.id, other.order.id);
      expect(await statusOf(mark(detail, 1, { evidenceDocumentId: doc }))).toEqual({
        status: 422,
        code: 'invalid_evidence_document',
      });
      const after = await service.detail(detail.order.id);
      expect(after.schedule[1]!.status).toBe('planned');
      expect(after.order.version).toBe(1);
    },
  );

  // Round 5 P2: a line freezes the evidence it takes, so the file must hold its bytes first. 422, the line stays
  // planned, and nothing is frozen empty.
  it.each<[string, (orderId: string) => Promise<string>]>([
    [
      'reserved on the order route with its bytes never sent',
      async (id) =>
        (
          await evidence.service.create('sales_order', id, {
            filename: 'evidence.pdf',
            declaredMime: 'application/pdf',
            sizeBytes: EVIDENCE_PDF.length,
          })
        ).documentId,
    ],
    [
      'whose upload claimed its version but has not recorded its bytes yet',
      async (id) => {
        const created = await evidence.service.create('sales_order', id, {
          filename: 'evidence.pdf',
          declaredMime: 'application/pdf',
          sizeBytes: EVIDENCE_PDF.length,
        });
        await setVersionStatus(created.documentId, 1, 'quarantined');
        return created.documentId;
      },
    ],
    [
      'found infected, then given a version 2 that was never sent',
      async (id) => {
        const doc = await evidence.upload('sales_order', id);
        await setVersionStatus(doc, 1, 'infected');
        await addVersionRow(doc, 2, 'awaiting_content');
        return doc;
      },
    ],
    [
      'whose every version was rejected',
      async (id) => {
        const doc = await evidence.upload('sales_order', id);
        await setVersionStatus(doc, 1, 'rejected');
        return doc;
      },
    ],
  ])('refuses evidence %s with 422 and leaves the line planned', async (_label, docOf) => {
    const detail = await confirm(await acceptedQuotation());
    const doc = await docOf(detail.order.id);
    const refused = await mark(detail, 1, { evidenceDocumentId: doc }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(HttpException);
    expect((refused as HttpException).getStatus()).toBe(422);
    expect((refused as HttpException).getResponse()).toMatchObject({
      code: 'invalid_evidence_document',
      message: expect.stringMatching(/has not finished uploading/) as string,
    });
    const after = await service.detail(detail.order.id);
    expect(after.schedule[1]!.status).toBe('planned');
    expect(after.order.version).toBe(1);
  });

  // Round 5 FU2: the dialog polls the scan status of its upload through the record's own route. A custom role holding the
  // record's grant but not documents.read is refused by the generic read route (assertReadRoute); this one needs only the grant.
  it('reads the scan status of an order evidence file by the order grant alone, and nothing else', async () => {
    const detail = await confirm(await acceptedQuotation());
    const doc = await evidence.upload('sales_order', detail.order.id);
    const grants = grantsOf('accountant');
    grants.delete('documents.read');
    grants.delete('documents.upload');
    current.grants = grants;

    const read = await evidence.service.read('sales_order', detail.order.id, doc);
    expect(read).toMatchObject({ id: doc, ownerType: 'evidence', ownerId: detail.order.id });
    expect(read.versions).toHaveLength(1);
    expect(read.versions[0]?.status).toBe('quarantined');

    // Not of this record, not of this kind, not a file, and no grant: each is refused without learning more.
    const other = await confirm(await acceptedQuotation());
    expect((await statusOf(evidence.service.read('sales_order', other.order.id, doc))).status).toBe(
      404,
    );
    expect(
      (await statusOf(evidence.service.read('vendor_bill', detail.order.id, doc))).status,
    ).toBe(404);
    expect(
      (await statusOf(evidence.service.read('sales_order', detail.order.id, randomUUID()))).status,
    ).toBe(404);
    current.grants = new Map();
    expect(
      (await statusOf(evidence.service.read('sales_order', detail.order.id, doc))).status,
    ).toBe(403);
  });

  // Round 5 FU2: an evidence file nobody saved is removed after 24 hours; a file a line took, and a young one, stay.
  it('sweeps evidence no record uses after 24 hours, and leaves a used or a young file alone', async () => {
    const detail = await confirm(await acceptedQuotation());
    const used = await evidence.upload('sales_order', detail.order.id);
    await mark(detail, 1, { evidenceDocumentId: used });
    const abandoned = await evidence.upload('sales_order', detail.order.id);
    const young = await evidence.upload('sales_order', detail.order.id);
    const aged = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx
        .update(documents)
        .set({ createdAt: new Date(aged) })
        .where(inArray(documents.id, [used, abandoned]));
      await tx
        .update(documentVersions)
        .set({ updatedAt: new Date(aged) })
        .where(inArray(documentVersions.documentId, [used, abandoned]));
    });
    const removeQuarantine = vi.fn().mockResolvedValue(undefined);
    const sweeper = new EvidenceSweeper(db, new AuditService(db), { removeQuarantine });

    expect(await sweeper.sweep()).toEqual({ removed: 1 });

    const removedAt = async (id: string) =>
      (
        await withTx(db, scopeA, systemActor('test'), (tx) =>
          tx.select({ removedAt: documents.removedAt }).from(documents).where(eq(documents.id, id)),
        )
      )[0]!.removedAt;
    expect(await removedAt(abandoned)).not.toBeNull();
    expect(await removedAt(used)).toBeNull();
    expect(await removedAt(young)).toBeNull();
    // The scan had not finished, so the quarantined bytes are deleted with the document.
    expect(removeQuarantine).toHaveBeenCalledOnce();
    // Nothing is left to do on the next pass.
    expect(await sweeper.sweep()).toEqual({ removed: 0 });
  });

  // FU7: a file uploaded in the confirm dialog is used once the confirm filed it, and unused before.
  it('sweeps an old file uploaded to a quotation version that no order filed, and keeps the one a confirm filed', async () => {
    const q = await acceptedQuotation();
    const filed = await uploadToVersion(q.currentVersionId);
    const unused = await uploadToVersion(q.currentVersionId);
    await confirm(q, [filed]);
    const aged = new Date(Date.now() - 25 * 60 * 60_000);
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx
        .update(documents)
        .set({ createdAt: aged })
        .where(inArray(documents.id, [filed, unused]));
      await tx
        .update(documentVersions)
        .set({ updatedAt: aged })
        .where(inArray(documentVersions.documentId, [filed, unused]));
    });
    const removeQuarantine = vi.fn().mockResolvedValue(undefined);
    const sweeper = new EvidenceSweeper(db, new AuditService(db), { removeQuarantine });

    expect(await sweeper.sweep()).toEqual({ removed: 1 });

    const removedAt = async (id: string) =>
      (
        await withTx(db, scopeA, systemActor('test'), (tx) =>
          tx.select({ removedAt: documents.removedAt }).from(documents).where(eq(documents.id, id)),
        )
      )[0]!.removedAt;
    expect(await removedAt(unused)).not.toBeNull();
    expect(await removedAt(filed)).toBeNull();
  });

  it('keeps an old evidence file a confirmed order filed in its evidence list', async () => {
    const detail = await confirm(await acceptedQuotation());
    const filed = await evidence.upload('sales_order', detail.order.id);
    const aged = new Date(Date.now() - 25 * 60 * 60_000);
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx.update(documents).set({ createdAt: aged }).where(eq(documents.id, filed));
      await tx
        .update(documentVersions)
        .set({ updatedAt: aged })
        .where(eq(documentVersions.documentId, filed));
      await tx.insert(salesOrderEvidence).values({
        ...scopeA,
        salesOrderId: detail.order.id,
        evidenceKind: 'signed_quote',
        documentId: filed,
        createdBy: f.ownerUserId,
      });
    });
    const sweeper = new EvidenceSweeper(db, new AuditService(db), {
      removeQuarantine: vi.fn().mockResolvedValue(undefined),
    });

    expect(await sweeper.sweep()).toEqual({ removed: 0 });
    const [row] = await db
      .select({ removedAt: documents.removedAt })
      .from(documents)
      .where(eq(documents.id, filed));
    expect(row!.removedAt).toBeNull();
  });

  // C28: a file the customer sent after accepting is named only by its portal row, and stays.
  it('keeps an old evidence file the customer sent after accepting', async () => {
    const q = await portalAcceptedQuotation();
    const owner = { ownerType: 'evidence', ownerId: q.currentVersionId };
    const sent = await cleanDocument(owner);
    const unsent = await cleanDocument(owner);
    await portalFile(q, sent, 'purchase_order');
    const aged = new Date(Date.now() - 25 * 60 * 60_000);
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx
        .update(documents)
        .set({ createdAt: aged })
        .where(inArray(documents.id, [sent, unsent]));
      await tx
        .update(documentVersions)
        .set({ updatedAt: aged })
        .where(inArray(documentVersions.documentId, [sent, unsent]));
    });
    const sweeper = new EvidenceSweeper(db, new AuditService(db), {
      removeQuarantine: vi.fn().mockResolvedValue(undefined),
    });

    await sweeper.sweep();
    const removedAt = async (id: string) =>
      (
        await withTx(db, scopeA, systemActor('test'), (tx) =>
          tx.select({ removedAt: documents.removedAt }).from(documents).where(eq(documents.id, id)),
        )
      )[0]!.removedAt;
    expect(await removedAt(sent)).toBeNull();
    expect(await removedAt(unsent)).not.toBeNull();
  });

  it('freezes the evidence a line took: no removal, new version or bytes while the order still takes evidence', async () => {
    const detail = await confirm(await acceptedQuotation());
    const doc = await evidence.upload('sales_order', detail.order.id);
    // Marked on version 1, whose bytes were received.
    await mark(detail, 1, { evidenceDocumentId: doc });
    // A caller with both generic grants (documents.upload) and the order's own grant.
    current.grants = grantsOf('founder');
    const { scope, actor } = caller.current();
    // A later version cannot be opened, and one left waiting for its bytes takes none on the order route.
    const pending = await addVersionRow(doc, 2, 'awaiting_content', actor.id);
    expect(
      (
        await statusOf(
          evidence.service.receive(
            'sales_order',
            detail.order.id,
            doc,
            pending,
            Readable.from(EVIDENCE_PDF),
            EVIDENCE_PDF.length,
          ),
        )
      ).status,
    ).toBe(409);
    // Its uploader cannot remove it on the order's own route either.
    expect(await statusOf(evidence.service.remove('sales_order', detail.order.id, doc))).toEqual({
      status: 409,
      code: 'conflict',
    });
    expect(
      (
        await statusOf(
          withTx(db, scope, actor, (tx) =>
            evidence.documents.createVersion(tx, doc, {
              filename: 'swap.pdf',
              declaredMime: 'application/pdf',
              sizeBytes: 10,
            }),
          ),
        )
      ).status,
    ).toBe(409);
  });

  // Round 5 P2: Remove in the dialog (and closing it unsaved) goes through the order's own evidence route, which
  // the Accountant and Finance reach without documents.upload.
  it.each<[string, RoleKey]>([
    ['the Accountant', 'accountant'],
    ['Finance', 'finance'],
  ])(
    'lets %s remove their unused upload, which Mark billable then refuses; others and a marked file are refused',
    async (_label, role) => {
      const detail = await confirm(await acceptedQuotation());
      current.grants = grantsOf(role);
      current.userId = await seedOtherStaffUser(db, f);
      expect(principalNow().grants.has('documents.upload')).toBe(false);
      const removedOf = async (id: string) => {
        const [row] = await db
          .select({ removedAt: documents.removedAt })
          .from(documents)
          .where(eq(documents.id, id));
        return row?.removedAt !== null;
      };
      const abandoned = await evidence.upload('sales_order', detail.order.id);
      const kept = await evidence.upload('sales_order', detail.order.id);
      const uploader = current.userId;

      // Another holder of mark_billable on every order did not upload it; the bill and RFQ routes do not take it.
      current.userId = undefined;
      expect(
        await statusOf(evidence.service.remove('sales_order', detail.order.id, abandoned)),
      ).toEqual({ status: 403, code: 'forbidden' });
      current.userId = uploader;
      for (const kind of ['vendor_bill', 'rfq'] as const) {
        expect(
          (await statusOf(evidence.service.remove(kind, detail.order.id, abandoned))).status,
        ).toBe(404);
      }
      current.scope = scopeB;
      expect(
        (await statusOf(evidence.service.remove('sales_order', detail.order.id, abandoned))).status,
      ).toBe(404);
      current.scope = scopeA;
      expect(await removedOf(abandoned)).toBe(false);

      await evidence.service.remove('sales_order', detail.order.id, abandoned);
      expect(await removedOf(abandoned)).toBe(true);
      expect(await statusOf(mark(detail, 1, { evidenceDocumentId: abandoned }))).toEqual({
        status: 422,
        code: 'invalid_evidence_document',
      });

      await mark(detail, 1, { evidenceDocumentId: kept });
      expect(await statusOf(evidence.service.remove('sales_order', detail.order.id, kept))).toEqual(
        { status: 409, code: 'conflict' },
      );
      expect(await removedOf(kept)).toBe(false);
    },
  );

  // Round 5 P2: an evidence file is its uploader's own and changes only on the record's routes. The generic
  // new-version and remove routes refuse it, even to its uploader holding documents.upload, and its bytes are taken
  // only from the person who reserved it, on either route.
  it('refuses the generic new version and removal of evidence, and takes its bytes only from its uploader', async () => {
    const detail = await confirm(await acceptedQuotation());
    const refusalOf = async (promise: Promise<unknown>) => {
      const error = await promise.then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HttpException);
      return {
        status: (error as HttpException).getStatus(),
        body: (error as HttpException).getResponse(),
      };
    };
    const managed = {
      status: 409,
      body: expect.objectContaining({
        message: expect.stringMatching(/managed from its record/) as string,
      }) as Record<string, unknown>,
    };
    // Generic grants (documents.upload) and the order's own grant.
    current.grants = grantsOf('founder');
    current.userId = await seedOtherStaffUser(db, f);
    const uploader = caller.current();
    const unused = await evidence.upload('sales_order', detail.order.id);
    expect(await refusalOf(evidence.documents.remove(unused, { who: uploader }))).toEqual(managed);
    expect(
      await refusalOf(
        withTx(db, uploader.scope, uploader.actor, (tx) =>
          evidence.documents.createVersion(tx, unused, {
            filename: 'swap.pdf',
            declaredMime: 'application/pdf',
            sizeBytes: EVIDENCE_PDF.length,
          }),
        ),
      ),
    ).toEqual(managed);
    const [row] = await db
      .select({ removedAt: documents.removedAt })
      .from(documents)
      .where(eq(documents.id, unused));
    expect(row!.removedAt).toBeNull();
    expect(
      await db.select().from(documentVersions).where(eq(documentVersions.documentId, unused)),
    ).toHaveLength(1);

    // Reserved by the uploader; another holder of the same grants cannot send its bytes on either route.
    const reserved = await evidence.service.create('sales_order', detail.order.id, {
      filename: 'evidence.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: EVIDENCE_PDF.length,
    });
    current.userId = undefined;
    const other = caller.current();
    expect(
      await statusOf(
        evidence.service.receive(
          'sales_order',
          detail.order.id,
          reserved.documentId,
          reserved.versionId,
          Readable.from(EVIDENCE_PDF),
          EVIDENCE_PDF.length,
        ),
      ),
    ).toEqual({ status: 403, code: 'forbidden' });
    expect(
      await statusOf(
        evidence.documents.receiveContent(
          reserved.versionId,
          Readable.from(EVIDENCE_PDF),
          EVIDENCE_PDF.length,
          { documentId: reserved.documentId, who: other },
        ),
      ),
    ).toEqual({ status: 403, code: 'forbidden' });
    current.userId = uploader.actor.id;
    const received = await evidence.service.receive(
      'sales_order',
      detail.order.id,
      reserved.documentId,
      reserved.versionId,
      Readable.from(EVIDENCE_PDF),
      EVIDENCE_PDF.length,
    );
    expect(received.status).toBe('quarantined');
  });

  it('takes a file already filed as the order evidence (the dialog list), whatever its owner type', async () => {
    const detail = await confirm(await acceptedQuotation());
    // An older order: its evidence list names a file of an older owner type.
    const filed = await seedDocument();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.insert(salesOrderEvidence).values({
        ...scopeA,
        salesOrderId: detail.order.id,
        evidenceKind: 'signed_quote',
        documentId: filed,
      }),
    );
    const after = parsed(await mark(detail, 1, { evidenceDocumentId: filed }));
    expect(after.schedule[1]).toMatchObject({
      status: 'billable',
      billableEvidenceDocumentId: filed,
    });
  });

  // Round 5 P2: the order's filed list keeps older owner types working, but a file uploaded as another record's
  // evidence is never this order's, even when a row of the list names it.
  it.each<[string, (otherOrderId: string) => Promise<string>]>([
    ['evidence uploaded to another order', (otherId) => evidence.upload('sales_order', otherId)],
    [
      "a vendor bill's evidence",
      () => seedDocument(scopeA, { ownerType: 'evidence', ownerId: randomUUID() }),
    ],
    [
      "an RFQ's evidence",
      () => seedDocument(scopeA, { ownerType: 'evidence', ownerId: randomUUID() }),
    ],
  ])(
    'refuses %s found in the filed list with 422 and leaves the line planned',
    async (_label, docOf) => {
      const detail = await confirm(await acceptedQuotation());
      const other = await confirm(await acceptedQuotation());
      const foreign = await docOf(other.order.id);
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.insert(salesOrderEvidence).values({
          ...scopeA,
          salesOrderId: detail.order.id,
          evidenceKind: 'signed_quote',
          documentId: foreign,
          createdBy: f.ownerUserId,
        }),
      );
      expect(await statusOf(mark(detail, 1, { evidenceDocumentId: foreign }))).toEqual({
        status: 422,
        code: 'invalid_evidence_document',
      });
      const after = await service.detail(detail.order.id);
      expect(after.schedule[1]!.status).toBe('planned');
      expect(after.order.version).toBe(1);
    },
  );

  it('lets only a mark_billable holder upload evidence to the order, and only while a line is planned', async () => {
    const detail = await confirm(await acceptedQuotation());
    const file = { filename: 'uat.pdf', declaredMime: 'application/pdf', sizeBytes: 10 };
    current.grants = grantsOf('sales');
    expect(await statusOf(evidence.service.create('sales_order', detail.order.id, file))).toEqual({
      status: 403,
      code: 'forbidden',
    });
    // The bill and RFQ routes resolve an order id to nothing of theirs.
    current.grants = grantsOf('founder');
    for (const kind of ['vendor_bill', 'rfq'] as const) {
      expect((await statusOf(evidence.service.create(kind, detail.order.id, file))).status).toBe(
        404,
      );
    }
    current.scope = scopeB;
    expect(
      (await statusOf(evidence.service.create('sales_order', detail.order.id, file))).status,
    ).toBe(404);
    current.scope = scopeA;
    current.grants = grantsOf('accountant');
    const doc = await evidence.upload('sales_order', detail.order.id);
    for (const [index, version] of [
      [1, 1],
      [2, 2],
    ] as const) {
      await mark(detail, index, { evidenceDocumentId: doc, expectedVersion: version });
    }
    // Every schedule line is billable now: the order takes no more evidence.
    expect(
      (await statusOf(evidence.service.create('sales_order', detail.order.id, file))).status,
    ).toBe(409);
  });
});

// Audit #7: Sales reads its own order but holds no invoice.read, so an "Open invoice" link led to a refusal. The
// order now names each held invoice (number and status only) under its own read, and says per line whether the
// caller may open it, by the same invoice.read filter the invoice route applies.
describe('SalesOrdersService.detail held invoices (audit #7)', () => {
  async function holdInvoice(detail: SalesOrderDetail): Promise<string> {
    const line = detail.schedule[0]!;
    return withTx(db, scopeA, userActor(), async (tx) => {
      const [row] = await tx
        .insert(invoices)
        .values({
          supplyType: detail.order.supplyType,
          tenantId: scopeA.tenantId,
          organizationId: scopeA.organizationId,
          kind: 'tax_invoice',
          status: 'draft',
          customerPartyId: f.customerPartyId,
          salesOrderId: detail.order.id,
          scheduleLineId: line.id,
          currency: 'NPR',
        })
        .returning({ id: invoices.id });
      await tx
        .update(billingScheduleLines)
        .set({ status: 'drafted', invoiceId: row!.id })
        .where(eq(billingScheduleLines.id, line.id));
      return row!.id;
    });
  }

  it('names the invoice to Sales without a link, and only the number and status', async () => {
    const detail = await confirm(await acceptedQuotation());
    const invoiceId = await holdInvoice(detail);

    const asSales = parsed(await service.detail(detail.order.id));
    const held = asSales.schedule[0]!;
    expect(held.invoiceId).toBe(invoiceId);
    expect(held.invoice).toEqual({ number: null, status: 'draft' });
    expect(Object.keys(held.invoice!).sort()).toEqual(['number', 'status']);
    expect(held.can).toEqual({ openInvoice: false });
    expect(asSales.schedule[1]!.invoice).toBeNull();
    expect(asSales.schedule[1]!.can).toEqual({ openInvoice: false });
    expect(asSales.can).toEqual({
      renewRecurrence: false,
      endRecurrence: false,
      markBillable: false,
      draftInvoice: false,
      confirm: false,
      releaseDelivery: false,
      // Confirmed and held, but none of these roles holds sales_order.delivery_release.
      releaseDeliveryBlockedBy: 'permission',
      releaseDeliveryAllowedRoles: [],
      releaseSoleEligible: false,
    });
  });

  it('lets a role that reads invoices open it, and follows a live grant given to Sales', async () => {
    const detail = await confirm(await acceptedQuotation());
    await holdInvoice(detail);

    current.grants = grantsOf('accountant');
    const asAccountant = parsed(await service.detail(detail.order.id));
    expect(asAccountant.schedule[0]!.can).toEqual({ openInvoice: true });
    expect(asAccountant.can).toEqual({
      renewRecurrence: false,
      endRecurrence: false,
      markBillable: true,
      draftInvoice: true,
      confirm: false,
      releaseDelivery: false,
      // Confirmed and held, but none of these roles holds sales_order.delivery_release.
      releaseDeliveryBlockedBy: 'permission',
      releaseDeliveryAllowedRoles: [],
      releaseSoleEligible: false,
    });

    current.grants = new Map([...grantsOf('sales'), ['invoice.read', 'all']]);
    const asEditedSales = parsed(await service.detail(detail.order.id));
    expect(asEditedSales.schedule[0]!.can).toEqual({ openInvoice: true });
    expect(asEditedSales.can).toEqual({
      renewRecurrence: false,
      endRecurrence: false,
      markBillable: false,
      draftInvoice: false,
      confirm: false,
      releaseDelivery: false,
      // Confirmed and held, but none of these roles holds sales_order.delivery_release.
      releaseDeliveryBlockedBy: 'permission',
      releaseDeliveryAllowedRoles: [],
      releaseSoleEligible: false,
    });
  });
});

describe('saved reach on sales orders (U20a phase 2)', () => {
  const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);
  const moveQuotation = (quotationId: string, ownerUserId: string) =>
    withTx(db, scopeA, userActor(), (tx) =>
      tx.update(quotations).set({ ownerUserId }).where(eq(quotations.id, quotationId)),
    );

  it('own and department read the orders the caller confirmed or whose quotation they own: list, summary and detail agree', async () => {
    const otherOwner = await seedOtherStaffUser(db, f);
    const myQuote = await acceptedQuotation();
    const confirmedQuote = await acceptedQuotation();
    const neitherQuote = await acceptedQuotation();
    current.userId = otherOwner;
    const ofMyQuote = await confirm(myQuote);
    const neither = await confirm(neitherQuote);
    current.userId = undefined;
    const confirmedByMe = await confirm(confirmedQuote);
    await moveQuotation(confirmedQuote.id, otherOwner);
    await moveQuotation(neitherQuote.id, otherOwner);

    // Orders carry no department, so `department` reaches exactly what `own` reaches.
    for (const reach of ['own', 'department'] as const) {
      current.grants = new Map([...grantsOf('sales'), ['sales_order.read', reach]]);
      // A department of the caller's own, which no order carries.
      current.departmentId = randomUUID();
      const page = await service.list({ limit: EVERY_ROW });
      expect(ids(page.rows), reach).toEqual(
        expect.arrayContaining([ofMyQuote.order.id, confirmedByMe.order.id]),
      );
      expect(ids(page.rows), reach).not.toContain(neither.order.id);
      expect(page.total, reach).toBe(page.rows.length);
      expect((await service.summary({})).total, reach).toBe(page.total);
      for (const visible of [ofMyQuote, confirmedByMe]) {
        expect((await service.detail(visible.order.id)).order.id).toBe(visible.order.id);
      }
      expect(await statusOf(service.detail(neither.order.id)), reach).toEqual({
        status: 404,
        code: 'not_found',
      });
    }

    current.grants = grantsOf('accountant');
    expect((await service.detail(neither.order.id)).order.id).toBe(neither.order.id);
    expect(ids((await service.list({})).rows)).toContain(neither.order.id);
  });

  it('the registry alone reaches an order through its quotation owner, so every scopeWhereFor agrees (U20a2-Q1)', async () => {
    const otherOwner = await seedOtherStaffUser(db, f);
    const mine = await acceptedQuotation();
    const theirs = await acceptedQuotation();
    current.userId = otherOwner;
    const ofMyQuote = await confirm(mine);
    const ofTheirQuote = await confirm(theirs);
    current.userId = undefined;
    await moveQuotation(theirs.id, otherOwner);

    for (const reach of ['own', 'department'] as const) {
      current.grants = new Map([...grantsOf('sales'), ['sales_order.read', reach]]);
      const where = scopeWhereFor(principalNow(), salesOrders, 'sales_order.read');
      const rows = await withTx(db, scopeA, userActor(), (tx) =>
        tx.select({ id: salesOrders.id }).from(salesOrders).where(where),
      );
      expect(ids(rows), reach).toContain(ofMyQuote.order.id);
      expect(ids(rows), reach).not.toContain(ofTheirQuote.order.id);
    }
  });

  it('mark billable is a 404 outside the read and a 403 outside the mark-billable reach', async () => {
    const otherOwner = await seedOtherStaffUser(db, f);
    const q = await acceptedQuotation();
    current.userId = otherOwner;
    const theirs = await confirm(q);
    current.userId = undefined;
    await moveQuotation(q.id, otherOwner);
    // The milestone line needs evidence, so a caller who passes both checks gets that 422 and changes nothing.
    const markMilestone = () =>
      service.markBillable(
        theirs.order.id,
        theirs.schedule[1]!.id,
        { expectedVersion: theirs.order.version },
        `mark-${randomUUID()}`,
      );

    current.grants = new Map([...grantsOf('accountant'), ['sales_order.mark_billable', 'own']]);
    expect(await statusOf(markMilestone())).toEqual({ status: 403, code: 'forbidden' });
    expect((await service.detail(theirs.order.id)).can!.markBillable).toBe(false);

    current.grants = new Map([...grantsOf('accountant'), ['sales_order.read', 'own']]);
    expect(await statusOf(markMilestone())).toEqual({ status: 404, code: 'not_found' });

    current.grants = grantsOf('accountant');
    expect(await statusOf(markMilestone())).toEqual({ status: 422, code: 'evidence_required' });
    expect((await service.detail(theirs.order.id)).can!.markBillable).toBe(true);
  });
});

// --------------------------------------------------------------------------------------- lock order

it('carries classification through acceptance, the schedule invoice and its credit with identical totals', async () => {
  const audit = new AuditService(db);
  const auth = authz as unknown as AuthzService;
  const ledger = new LedgerService();
  const invoicing = new InvoiceDraftingService(
    db,
    auth,
    audit,
    caller,
    ledger,
    new CurrencyEnabledService(settings),
    () => NOW,
  );
  const notes = new NoteDraftingService(db, auth, audit, caller, ledger, invoicing, () => NOW);
  // Every sale kind bills the same schedule here (C18 made goods default to 100% advance), so the totals compare.
  const sameSchedule = {
    goods: DEFAULT_SALES_SCHEDULE,
    service: DEFAULT_SALES_SCHEDULE,
    mixed: DEFAULT_SALES_SCHEDULE,
  };
  await withTx(
    db,
    scopeA,
    userActor(),
    async (tx) => await settings.set(tx, 'sales.default_schedule_by_kind', sameSchedule),
  );
  const totals = [];
  for (const supplyType of [null, 'mixed', 'goods'] as const) {
    current.grants = grantsOf('sales');
    const line = {
      description: 'Hardware',
      uom: 'roll',
      quantity: '1',
      unitPrice: '1000',
      taxCodeId: f.taxCodeVat13Id,
    };
    const opportunityId = await seedOpportunity();
    let q: QuotationDto;
    if (supplyType === null) {
      // A pre-classification draft has no type. Save its lines through the normal draft editor.
      const [id, vid] = await withTx(db, scopeA, systemActor('legacy'), async (tx) => {
        const [head] = await tx
          .insert(quotations)
          .values({
            ...scopeA,
            number: 'QT-' + randomUUID(),
            customerPartyId: f.customerPartyId,
            opportunityId,
            ownerUserId: f.ownerUserId,
          })
          .returning();
        const [version] = await tx
          .insert(quotationVersions)
          .values({
            ...scopeA,
            quotationId: head!.id,
            revisionNo: 1,
            currency: 'NPR',
            issueDate: GOLDEN_ISSUE_DATE,
            validUntil: '2026-12-09',
          })
          .returning();
        await tx
          .update(quotations)
          .set({ currentVersionId: version!.id })
          .where(eq(quotations.id, head!.id));
        return [head!.id, version!.id] as const;
      });
      await drafting.updateDraft(id, vid, {
        expectedVersion: 1,
        lines: [line, { ...line, description: 'Installation' }],
      });
      q = (await drafting.detail(id)).quotation;
    } else
      q = await drafting.create(
        {
          opportunityId,
          currency: 'NPR',
          issueDate: GOLDEN_ISSUE_DATE,
          validUntil: '2026-12-09',
          ...(supplyType === 'mixed' ? {} : { supplyType }),
          lines: [
            { ...line, kind: 'goods', hsCode: '84713000' },
            {
              ...line,
              description: 'Installation',
              ...(supplyType === 'mixed' ? { kind: 'service' } : {}),
            },
          ],
        },
        randomUUID(),
      );
    expect(q.supplyType).toBe(supplyType);
    const quotationTotals = (await drafting.detail(q.id)).versions[0]!.totals;
    const version = await sendQuotation(q);
    await recorder.record(
      q.id,
      q.currentVersionId,
      {
        outcome: 'accepted',
        decidedOn: DECIDED_ON,
        evidenceKinds: ['signed_quote'],
        expectedVersion: version,
      },
      randomUUID(),
    );
    current.grants = grantsOf('accountant');
    const so = await confirm(q);
    expect(so.order.supplyType).toBe(supplyType);
    expect(so.lines[0]?.hsCode).toBe(supplyType === null ? null : '84713000');
    const suggestions = () =>
      db
        .execute<{ id: string }>(
          sql`select id from app.sales_line_suggestions where tenant_id=${f.tenantId} order by id`,
        )
        .then((r) => r.rows);
    const before = await suggestions();
    const policy = (mode: 'required' | 'optional') =>
      withTx(db, scopeA, systemActor('hs-policy'), (tx) =>
        settings.set(tx, 'tax.hs_code', { mode }),
      );
    await policy('required');
    const invoice = await invoicing.draftFromSchedule(
      { scheduleLineId: so.schedule[0]!.id },
      randomUUID(),
    );
    const item = {
      kind: supplyType === null ? null : 'goods',
      hsCode: supplyType === null ? null : '84713000',
    };
    expect(invoice.invoice.supplyType).toBe(supplyType);
    expect(invoice.lines[0]).toMatchObject(item);
    expect(invoice.lines).toHaveLength(2);
    const id = invoice.invoice.id;
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx.execute(
        sql`update app.invoices set status='approved',version=version+1 where id=${id}`,
      );
      await tx.execute(sql`update app.invoices set status='issued',number=${'INV-' + id},seq=${70000 + totals.length},fiscal_year='2083/84',
        issue_date='2026-11-20',issue_date_bs='2083-08-05',due_date='2026-12-20',fx_rate=1,amount_npr=total,
        seller_snapshot='{}',buyer_snapshot='{}',content_hash=sha256('test'::bytea),issued_at=now(),version=version+1 where id=${id}`);
    });
    current.grants = grantsOf('finance');
    const credit = await notes.draftCreditNote(
      {
        originalInvoiceId: id,
        reason: 'Return',
        lines: [{ originalLineNo: 1, quantity: invoice.lines[0]!.quantity }],
      },
      randomUUID(),
    );
    expect(credit.invoice.supplyType).toBe(supplyType);
    expect(credit.lines[0]).toMatchObject(item);
    expect(await suggestions()).toEqual(before);
    current.grants = grantsOf('accountant');
    totals.push(
      JSON.stringify([
        quotationTotals,
        so.order.totals,
        invoice.invoice.totals,
        credit.invoice.totals,
      ]),
    );
    await policy('optional');
    if (supplyType === null) continue;
    const proformaBody = {
      customerId: f.customerPartyId,
      currency: 'NPR' as const,
      salesOrderId: so.order.id,
      lines: [
        { ...line, kind: supplyType === 'goods' ? ('goods' as const) : ('service' as const) },
      ],
    };
    const proforma = await invoicing.draftProforma(proformaBody, randomUUID());
    expect(proforma.invoice.supplyType).toBe(supplyType);
    await expect(
      invoicing.draftProforma(
        { ...proformaBody, supplyType: supplyType === 'goods' ? 'service' : 'goods' },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ status: 422, response: { code: 'supply_type_mismatch' } });
    current.grants = grantsOf('finance');
    const debit = await notes.draftDebitNote(
      { originalInvoiceId: id, reason: 'Extra work', lines: proformaBody.lines },
      randomUUID(),
    );
    expect(debit.invoice.supplyType).toBe(supplyType);
  }
  expect(new Set(totals).size).toBe(1);
  await withTx(
    db,
    scopeA,
    userActor(),
    async (tx) =>
      await settings.set(
        tx,
        'sales.default_schedule_by_kind',
        SETTING_DEFAULTS['sales.default_schedule_by_kind'],
      ),
  );
});

describe('confirm and a draft of the advance line at once (lock order)', () => {
  it('serialises on the sales order: the confirm commits, then the advance invoice is drafted', async () => {
    const q = await acceptedQuotation();
    const [order] = await liveOrders(q.id);
    const [advance] = await db
      .select()
      .from(billingScheduleLines)
      .where(eq(billingScheduleLines.salesOrderId, order!.id))
      .orderBy(billingScheduleLines.seq);
    expect(advance).toMatchObject({ trigger: 'advance', status: 'planned' });

    current.grants = grantsOf('accountant');
    current.userId = await seedOtherStaffUser(db, f);
    const invoicing = new InvoiceDraftingService(
      db,
      authz as unknown as AuthzService,
      new AuditService(db),
      caller,
      new LedgerService(),
      new CurrencyEnabledService(settings),
      () => NOW,
    );

    // The container's superuser holds the advance line, so the confirm stops at it; then a draft of that line starts.
    // Order first (now), the draft waits behind the confirm. Line first (the old order), the confirm waits on the
    // draft's order lock while the draft waits on the confirm's line lock: a deadlock, or a 409 for the draft.
    const superPool = new Pool({ connectionString: testDb.adminUrl, max: 2 });
    const waiters = async (n: number, stop: () => boolean): Promise<boolean> => {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const { rows } = await superPool.query<{ n: number }>(
          'SELECT count(DISTINCT l.pid)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid WHERE NOT l.granted AND a.datname = current_database()',
        );
        if ((rows[0]?.n ?? 0) >= n) return true;
        if (stop() || Date.now() > deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    const blocker = await superPool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT id FROM app.billing_schedule_lines WHERE id = $1 FOR NO KEY UPDATE',
        [advance!.id],
      );
      let settled = 0;
      const confirming = confirm(q).finally(() => (settled += 1));
      confirming.catch(() => undefined);
      expect(await waiters(1, () => settled > 0)).toBe(true);
      const drafting = invoicing
        .draftFromSchedule({ scheduleLineId: advance!.id }, `inv-${randomUUID()}`)
        .finally(() => (settled += 1));
      drafting.catch(() => undefined);
      expect(await waiters(2, () => settled > 0)).toBe(true);
      await blocker.query('COMMIT');

      const [confirmed, drafted] = await Promise.allSettled([confirming, drafting]);
      expect(confirmed.status).toBe('fulfilled');
      expect(drafted.status).toBe('fulfilled');
    } finally {
      await blocker.query('ROLLBACK').catch(() => undefined);
      blocker.release();
      await superPool.end();
    }

    // No evidence row was filed: its foreign-key lock on the order would serialise the two on its own.
    expect(
      await db
        .select()
        .from(salesOrderEvidence)
        .where(eq(salesOrderEvidence.salesOrderId, order!.id)),
    ).toHaveLength(0);
    const [after] = await liveOrders(q.id);
    expect(after).toMatchObject({ id: order!.id, status: 'confirmed' });
    const [line] = await db
      .select()
      .from(billingScheduleLines)
      .where(eq(billingScheduleLines.id, advance!.id));
    expect(line).toMatchObject({ status: 'drafted' });
    expect(line!.invoiceId).not.toBeNull();
  });
});

// ------------------------------------------------------------------------------------ credit hold

describe('credit hold at the hand-over to a sales order (F1-Q20, F1-Q26)', () => {
  let credit: CreditHoldService;
  let ledger: LedgerService;
  let financeUser: string;
  /**
   * A customer of its own for every test: a confirmed order counts against the limit until it is invoiced (R5 FU4),
   * so the orders other tests of the file confirmed for the shared fixture customer must not count here.
   */
  let party: string;
  const accepted = (options: { unitPrice?: string } = {}) =>
    acceptedQuotation({ ...options, customerId: party });

  beforeEach(async () => {
    const { partyId } = await createParty(db.$client, { tenantId: f.tenantId, kind: 'customer' });
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
            VALUES (${partyId}, ${f.tenantId}, ${`CUS-${partyId.slice(0, 8)}`}, 'Credit Pvt. Ltd.', 'credit',
                    'Ring Road', 'Kathmandu')`,
      ),
    );
    party = partyId;
  });

  beforeAll(async () => {
    credit = new CreditHoldService(
      db,
      caller,
      authz as unknown as AuthzService,
      new AuditService(db),
    );
    ledger = new LedgerService();
    financeUser = await seedOtherStaffUser(db, f);
  });

  async function setLimit(creditLimit: string | null): Promise<void> {
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx
        .insert(partyAccounts)
        .values({ ...scopeA, partyId: party, creditLimit })
        .onConflictDoUpdate({
          target: [partyAccounts.tenantId, partyAccounts.organizationId, partyAccounts.partyId],
          set: { creditLimit },
        }),
    );
  }

  /** An open receivable item of the fixture's customer, as an issued invoice or a received payment leaves it. */
  async function openItem(
    direction: 'debit' | 'credit',
    currency: 'NPR' | 'USD',
    amount: string,
    fxRate = '1',
  ): Promise<void> {
    const amountNpr = (Number(amount) * Number(fxRate)).toFixed(2);
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      ledger.openItem(tx, scopeA, systemActor('test'), {
        side: 'receivable',
        direction,
        partyId: party,
        sourceType: direction === 'debit' ? 'tax_invoice' : 'payment',
        sourceId: randomUUID(),
        currency,
        amount,
        amountNpr,
        fxRate,
        ...(currency === 'NPR' ? {} : { fxSource: 'nrb', fxDate: DECIDED_ON }),
        accountingDate: DECIDED_ON,
        documentDate: DECIDED_ON,
      }),
    );
  }

  /**
   * Brings the fixture's customer (shared by every test in the file) back to owing nothing, with one offsetting open
   * item, so a test's amounts are its own.
   */
  async function settleReceivables(): Promise<void> {
    const { exposure } = await withTx(db, scopeA, systemActor('test'), (tx) =>
      creditPosition(tx, scopeA, party, {
        version: { currency: 'NPR', total: '0.00', amountNpr: null },
      }),
    );
    if (exposure.startsWith('-')) await openItem('debit', 'NPR', exposure.slice(1));
    else if (exposure !== '0.00') await openItem('credit', 'NPR', exposure);
  }

  async function holdOf(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof HttpException) {
        return { status: error.getStatus(), body: error.getResponse() as Record<string, unknown> };
      }
      throw error;
    }
    throw new Error('expected the call to fail');
  }

  const asFinance = () => {
    current.grants = grantsOf('finance');
    current.userId = financeUser;
  };

  /**
   * The override as the workspace sends it (R5 FU10): for the quotation's current version, at the order value Finance
   * saw (its NPR snapshot, by default).
   */
  async function overrideOf(q: QuotationDto, reason: string, orderValue?: string) {
    return credit.override(q.opportunityId, {
      reason,
      quotationVersionId: q.currentVersionId,
      orderValue: orderValue ?? (await versionRow(q.currentVersionId)).amountNpr!,
    });
  }

  it('holds over the limit only, lets Finance override with a reason, then confirms with the same key', async () => {
    // NPR 80,000.00 invoiced + USD 200.00 at 133.50 (26,700.00) less a NPR 6,700.00 payment = 100,000.00 owed,
    // and an order of 10,000.00 + 13% VAT = 11,300.00: exactly the limit.
    await setLimit('111300.00');
    try {
      await openItem('debit', 'NPR', '80000.00');
      await openItem('debit', 'USD', '200.00', '133.50');
      await openItem('credit', 'NPR', '6700.00');

      const atLimit = await accepted({ unitPrice: '10000.00' });
      expect((await versionRow(atLimit.currentVersionId)).amountNpr).toBe('11300.00');
      expect(parsed(await confirm(atLimit)).order.status).toBe('confirmed');

      await openItem('debit', 'NPR', '0.01');
      const q = await accepted({ unitPrice: '10000.00' });
      const key = `so-${randomUUID()}`;
      const refused = await holdOf(confirm(q, [], key));
      expect(refused.status).toBe(409);
      // The deal only: Sales confirms, and the amounts are for holders of credit.override.
      expect(refused.body).toMatchObject({
        code: 'credit_hold',
        details: { opportunityId: q.opportunityId },
      });
      expect(JSON.stringify(refused.body)).not.toMatch(/100000|111300|11300/);
      // The acceptance drafted the order (F1-Q25); the hold leaves it a draft, with no number.
      const [heldDraft] = await liveOrders(q.id);
      expect(await orderStatuses(q.id)).toEqual(['draft']);
      expect(heldDraft?.number).toBeNull();

      // The deal's own page carries the flag for whoever reads the deal, amounts only through credit.override.
      const deal = OpportunityDtoSchema.parse(await opportunitiesService.get(q.opportunityId));
      // The draft order the acceptance made is not a sales order yet: the hold still stands in its way.
      expect(deal.creditHold).toEqual({ held: true, overridden: false, ordered: false });
      expect((await statusOf(credit.get(q.opportunityId))).status).toBe(403);
      expect((await statusOf(overrideOf(q, 'Sales says fine'))).status).toBe(403);

      asFinance();
      const before = CreditHoldDtoSchema.parse(await credit.get(q.opportunityId));
      expect(before).toMatchObject({
        creditLimit: '111300.00',
        exposure: '100000.01',
        // The first order (exactly at the limit) is confirmed and not invoiced yet: it counts too.
        uninvoiced: '11300.00',
        orderValue: '11300.00',
        exposureWithOrder: '122600.01',
        held: true,
        override: null,
      });
      const overridden = CreditHoldDtoSchema.parse(await overrideOf(q, 'Advance cheque received'));
      expect(overridden.override).toMatchObject({
        reason: 'Advance cheque received',
        byUserId: financeUser,
      });
      // A second override keeps the first one.
      const again = await overrideOf(q, 'Another reason');
      expect(again.override).toEqual(overridden.override);
      const { rows } = await ownerPool.query(
        `SELECT meta FROM audit.audit_events
          WHERE tenant_id = $1 AND action = 'opportunity.credit_overridden' AND entity_id = $2`,
        [f.tenantId, q.opportunityId],
      );
      expect(rows).toEqual([
        {
          meta: {
            reason: 'Advance cheque received',
            creditLimit: '111300.00',
            exposure: '100000.01',
            uninvoiced: '11300.00',
            orderValue: '11300.00',
            quotationVersionId: q.currentVersionId,
            currency: 'NPR',
          },
        },
      ]);

      current.grants = grantsOf('sales');
      current.userId = undefined;
      const released = parsed(await confirm(q, [], key)).order;
      expect(released.status).toBe('confirmed');
      expect(released.id).toBe(heldDraft?.id);
      // Ordered: the quotation no longer counts as pending; the order counts as uninvoiced until it is invoiced,
      // and the customer is still over the limit for any further deal, but this deal has nothing left to hold:
      // its flag clears once its order is confirmed (R5 FU10).
      expect(
        OpportunityDtoSchema.parse(await opportunitiesService.get(q.opportunityId)).creditHold,
      ).toEqual({ held: false, overridden: true, ordered: true });
    } finally {
      await setLimit(null);
    }
  });

  /** The deal's flag (as Sales) and the credit-hold page (as Finance), read the way each actor reads them. */
  async function flagAndPage(opportunityId: string) {
    const grants = current.grants;
    const userId = current.userId;
    current.grants = grantsOf('sales');
    current.userId = undefined;
    const flag = OpportunityDtoSchema.parse(
      await opportunitiesService.get(opportunityId),
    ).creditHold;
    asFinance();
    const page = CreditHoldDtoSchema.parse(await credit.get(opportunityId));
    current.grants = grants;
    current.userId = userId;
    return { flag, page };
  }

  // Kuu R4a Q1b. On the receivables-only rule this deal was not held at all (90,000.00 < 100,000.00): the confirm
  // went through, and an override, had the gate held, answered 409 "not on credit hold" (the deadlock).
  it('holds a customer at 90,000 of a 100,000 limit for this order, lets the override through, and stops counting the order once confirmed', async () => {
    // 95,000.00 invoiced less 5,000.00 paid = 90,000.00 owed; the order is 20,000.00 + 13% VAT = 22,600.00.
    await settleReceivables();
    await setLimit('100000.00');
    try {
      await openItem('debit', 'NPR', '95000.00');
      await openItem('credit', 'NPR', '5000.00');
      const q = await accepted({ unitPrice: '20000.00' });
      expect((await versionRow(q.currentVersionId)).amountNpr).toBe('22600.00');

      // The deal's flag (what Sales sees; receivables alone were under the limit) and the credit-hold page agree
      // with the gate, before it runs.
      expect(
        OpportunityDtoSchema.parse(await opportunitiesService.get(q.opportunityId)).creditHold
          ?.held,
      ).toBe(true);
      const before = await flagAndPage(q.opportunityId);
      expect(before.flag).toEqual({ held: true, overridden: false, ordered: false });
      expect(before.page).toMatchObject({
        creditLimit: '100000.00',
        exposure: '90000.00',
        uninvoiced: '0.00',
        orderValue: '22600.00',
        exposureWithOrder: '112600.00',
        held: true,
        override: null,
      });

      current.grants = grantsOf('sales');
      current.userId = undefined;
      const key = `so-${randomUUID()}`;
      const refused = await holdOf(confirm(q, [], key));
      expect(refused).toMatchObject({ status: 409, body: { code: 'credit_hold' } });

      asFinance();
      const overridden = CreditHoldDtoSchema.parse(
        await overrideOf(q, 'Director approved the order'),
      );
      expect(overridden.override?.reason).toBe('Director approved the order');
      const { rows } = await ownerPool.query(
        `SELECT meta FROM audit.audit_events
          WHERE tenant_id = $1 AND action = 'opportunity.credit_overridden' AND entity_id = $2`,
        [f.tenantId, q.opportunityId],
      );
      expect(rows).toEqual([
        {
          meta: {
            reason: 'Director approved the order',
            creditLimit: '100000.00',
            exposure: '90000.00',
            uninvoiced: '0.00',
            orderValue: '22600.00',
            quotationVersionId: q.currentVersionId,
            currency: 'NPR',
          },
        },
      ]);

      current.grants = grantsOf('sales');
      current.userId = undefined;
      expect(parsed(await confirm(q, [], key)).order.status).toBe('confirmed');

      // Confirmed: the order is no longer pending; it counts as uninvoiced until an invoice replaces it (below).
      const after = await flagAndPage(q.opportunityId);
      expect(after.flag).toEqual({ held: false, overridden: true, ordered: true });
      expect(after.page).toMatchObject({
        exposure: '90000.00',
        uninvoiced: '22600.00',
        orderValue: '0.00',
        exposureWithOrder: '112600.00',
        held: true,
      });
    } finally {
      await setLimit(null);
    }
  });

  it('confirms an order that keeps the customer under the limit, and holds everything at a 0.00 limit', async () => {
    await settleReceivables();
    await setLimit('100000.00');
    try {
      await openItem('debit', 'NPR', '50000.00');
      const under = await accepted({ unitPrice: '20000.00' });
      expect((await flagAndPage(under.opportunityId)).page).toMatchObject({
        exposureWithOrder: '72600.00',
        held: false,
      });
      expect(parsed(await confirm(under)).order.status).toBe('confirmed');

      await setLimit('0.00');
      const any = await accepted({ unitPrice: '1.00' });
      const { flag, page } = await flagAndPage(any.opportunityId);
      expect(flag?.held).toBe(true);
      expect(page).toMatchObject({ creditLimit: '0.00', orderValue: '1.13', held: true });
      current.grants = grantsOf('sales');
      current.userId = undefined;
      expect(await holdOf(confirm(any))).toMatchObject({
        status: 409,
        body: { code: 'credit_hold' },
      });
    } finally {
      await setLimit(null);
    }
  });

  it('refuses to override a deal that is not on hold, and answers 404 for a deal of another entity', async () => {
    const q = await accepted();
    asFinance();
    expect(CreditHoldDtoSchema.parse(await credit.get(q.opportunityId))).toMatchObject({
      creditLimit: null,
      held: false,
      override: null,
    });
    expect(await statusOf(overrideOf(q, 'Just in case'))).toEqual({
      status: 409,
      code: 'conflict',
    });
    current.scope = scopeB;
    expect((await statusOf(credit.get(q.opportunityId))).status).toBe(404);
  });

  // R5 FU6. Several confirms of one customer's orders at the same moment: each would pass the gate alone, but
  // together they are over the limit, so exactly one may pass. The confirm transaction takes the tenant's audit
  // lock before it reads the credit position and holds it to the commit (withTx), which serialises them: the
  // second one reads the first one's committed order. No deadlock (40P01) and no lock timeout (55P03).
  it('lets exactly one of several simultaneous confirms for one customer through', async () => {
    await setLimit('150000.00');
    try {
      const quotes = await Promise.all([0, 1, 2].map(() => accepted({ unitPrice: '80000.00' })));
      current.grants = grantsOf('sales');
      current.userId = undefined;
      const settled = await Promise.allSettled(quotes.map((q) => confirm(q)));
      const passed = settled.filter((r) => r.status === 'fulfilled');
      const refused = settled.flatMap((r) =>
        r.status === 'rejected' ? [r.reason as unknown] : [],
      );
      expect(passed).toHaveLength(1);
      expect(refused).toHaveLength(2);
      for (const error of refused) {
        expect(error).toBeInstanceOf(HttpException);
        expect((error as HttpException).getStatus()).toBe(409);
        expect((error as HttpException).getResponse()).toMatchObject({ code: 'credit_hold' });
      }
    } finally {
      await setLimit(null);
    }
  });

  // R5 FU4. Before: a confirmed order that no invoice covers yet counted nowhere, so a customer with no receivables
  // and a limit of 150,000.00 could confirm two orders of 90,400.00 on different deals.
  describe('a confirmed order counts until it is invoiced', () => {
    /** The first of two 90,400.00 (80,000.00 + 13% VAT) orders of the customer, confirmed. */
    async function twoOrders() {
      await setLimit('150000.00');
      const first = await accepted({ unitPrice: '80000.00' });
      const second = await accepted({ unitPrice: '80000.00' });
      expect((await versionRow(first.currentVersionId)).amountNpr).toBe('90400.00');
      current.grants = grantsOf('sales');
      current.userId = undefined;
      expect(parsed(await confirm(first)).order.status).toBe('confirmed');
      return { first, second };
    }

    let nextInvoiceSeq = 1;

    /** An issued tax invoice of the order (80,000.00 + 10,400.00 VAT), with the receivable an issue leaves. */
    async function issueInvoiceOf(
      orderId: string,
      foreign?: { fxRate: string; amountNpr: string },
    ): Promise<string> {
      const invoiceId = randomUUID();
      const currency = foreign === undefined ? 'NPR' : 'USD';
      const [subtotal, tax, total] =
        foreign === undefined ? [80000, 10400, 90400] : [884.96, 115.04, 1000];
      // Drafted, approved and issued the way the guard (invoices_guard) lets a row reach issued.
      await withTx(db, scopeA, systemActor('test'), async (tx) => {
        await tx.execute(sql`
          INSERT INTO app.invoices (id, tenant_id, organization_id, kind, status, customer_party_id, sales_order_id,
                                    currency, subtotal, taxable_vat_amount, tax_amount, total, supply_type)
          VALUES (${invoiceId}, ${f.tenantId}, ${scopeA.organizationId}, 'tax_invoice', 'draft', ${party},
                  ${orderId}, ${currency}, ${subtotal}, ${subtotal}, ${tax}, ${total}, 'service')`);
        await tx.execute(
          sql`UPDATE app.invoices SET status = 'approved', version = version + 1 WHERE id = ${invoiceId}`,
        );
        await tx.execute(sql`
          UPDATE app.invoices
             SET status = 'issued', number = ${`INV-${invoiceId.slice(0, 8)}`}, seq = ${nextInvoiceSeq++}, fiscal_year = '2083/84',
                 issue_date = '2026-11-20', issue_date_bs = '2083-08-05', due_date = '2026-12-20',
                 fx_rate = ${foreign?.fxRate ?? '1'},
                 fx_source = ${foreign === undefined ? null : 'nrb'}, fx_date = ${foreign === undefined ? null : '2026-11-20'}, amount_npr = ${foreign?.amountNpr ?? '90400.00'}, seller_snapshot = '{}'::jsonb, buyer_snapshot = '{}'::jsonb,
                 content_hash = sha256('invoice'::bytea), issued_at = now(), version = version + 1
           WHERE id = ${invoiceId}`);
      });
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        ledger.openItem(tx, scopeA, systemActor('test'), {
          side: 'receivable',
          direction: 'debit',
          partyId: party,
          sourceType: 'tax_invoice',
          sourceId: invoiceId,
          currency,
          amount: total.toFixed(2),
          amountNpr: foreign?.amountNpr ?? '90400.00',
          fxRate: foreign?.fxRate ?? '1',
          ...(foreign === undefined ? {} : { fxSource: 'nrb', fxDate: DECIDED_ON }),
          accountingDate: DECIDED_ON,
          documentDate: DECIDED_ON,
        }),
      );
      return invoiceId;
    }

    it('holds the second order of a customer with no receivables: the first is confirmed and not invoiced', async () => {
      const { second } = await twoOrders();
      expect(await holdOf(confirm(second))).toMatchObject({
        status: 409,
        body: { code: 'credit_hold' },
      });
      // The refusal is the same rule the deal's flag and the credit-hold page read (and the override acts on).
      const { flag, page } = await flagAndPage(second.opportunityId);
      expect(flag).toEqual({ held: true, overridden: false, ordered: false });
      expect(page).toMatchObject({
        creditLimit: '150000.00',
        exposure: '0.00',
        uninvoiced: '90400.00',
        orderValue: '90400.00',
        exposureWithOrder: '180800.00',
        held: true,
      });
      expect(await orderStatuses(second.id)).toEqual(['draft']);
      asFinance();
      expect((await overrideOf(second, 'Advance received')).override).toMatchObject({
        reason: 'Advance received',
        orderValue: '90400.00',
      });
      current.grants = grantsOf('sales');
      current.userId = undefined;
      expect(parsed(await confirm(second)).order.status).toBe('confirmed');
    });

    // R5 FU6. The deal's flag and the credit-hold page read the position in a read-only transaction. If the
    // receivables and the orders' balance were two statements (read committed: two snapshots), an invoice issued
    // between them dropped out of both: not yet a receivable at the first read, already subtracted at the second.
    it('keeps an invoice issued while the position is being read in the receivables or the order, never in neither', async () => {
      const { first, second } = await twoOrders();
      const [order] = await liveOrders(first.id);
      const dealCustomer = party;
      let issued = false;
      const position = await withTx(
        db,
        scopeA,
        systemActor('test'),
        async (tx) => {
          const interleaved = new Proxy(tx, {
            get(target, prop, receiver) {
              if (prop !== 'execute') return Reflect.get(target, prop, receiver) as unknown;
              return async (...args: Parameters<typeof tx.execute>) => {
                const result = await target.execute(...args);
                // The first statement of the position (the receivables, in the old code) is over: the invoice is
                // issued, and committed on another connection, before the transaction's next statement.
                if (!issued) {
                  issued = true;
                  await issueInvoiceOf(order!.id);
                }
                return result;
              };
            },
          });
          return creditPosition(interleaved, scopeA, dealCustomer, {
            opportunityId: second.opportunityId,
          });
        },
        READ_ONLY,
      );
      expect(issued).toBe(true);
      // Before the invoice: 90,400.00 not yet invoiced. After it: 90,400.00 owed. Never 0.00 for both.
      expect(
        new Decimal(position.exposure).plus(position.uninvoiced).toFixed(2),
        JSON.stringify(position),
      ).toBe('90400.00');
    });

    it('does not count it twice once an invoice is issued, and counts it again when credit notes cancel the invoice in full', async () => {
      const { first, second } = await twoOrders();
      const [order] = await liveOrders(first.id);
      const invoiceId = await issueInvoiceOf(order!.id);

      // The invoice is a receivable now, the order has nothing left to invoice: 90,400.00 once, not twice.
      expect((await flagAndPage(second.opportunityId)).page).toMatchObject({
        exposure: '90400.00',
        uninvoiced: '0.00',
        orderValue: '90400.00',
        exposureWithOrder: '180800.00',
      });

      // Credit notes cancel the invoice in full: the receivable nets to nothing and the order has all of its value
      // to invoice again (its schedule line is free for a new tax invoice).
      await withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute(
          sql`UPDATE app.invoices SET credited_in_full_at = now() WHERE id = ${invoiceId}`,
        ),
      );
      await openItem('credit', 'NPR', '90400.00');
      expect((await flagAndPage(second.opportunityId)).page).toMatchObject({
        exposure: '0.00',
        uninvoiced: '90400.00',
        exposureWithOrder: '180800.00',
      });
    });

    it("works out what is left in the order's own currency: the invoice froze another rate", async () => {
      const { first, second } = await twoOrders();
      const [order] = await liveOrders(first.id);
      // The order was priced at 130 NPR per USD (USD 1,000.00 = 130,000.00) and invoiced in full when the rate was 128.
      await withTx(db, scopeA, systemActor('test'), async (tx) => {
        await tx.execute(sql`
          UPDATE app.sales_orders
             SET currency = 'USD', subtotal = 884.96, taxable_amount = 884.96, tax_amount = 115.04, total = 1000.00,
                 fx_rate = 130, fx_source = 'nrb', fx_date = '2026-11-19', amount_npr = 130000.00
           WHERE id = ${order!.id}`);
        // The schedule lines follow the order total by their shares.
        await tx.execute(sql`
          UPDATE app.billing_schedule_lines
             SET amount = round(1000.00 * percent / 100, 2), amount_npr = round(130000.00 * percent / 100, 2)
           WHERE sales_order_id = ${order!.id}`);
      });
      expect((await flagAndPage(second.opportunityId)).page).toMatchObject({
        exposure: '0.00',
        uninvoiced: '130000.00',
      });
      await issueInvoiceOf(order!.id, { fxRate: '128', amountNpr: '128000.00' });
      // Nothing is left to invoice. Subtracting the NPR snapshots would leave a phantom 2,000.00.
      expect((await flagAndPage(second.opportunityId)).page).toMatchObject({
        exposure: '128000.00',
        uninvoiced: '0.00',
      });
    });
  });

  // R5 FU4. Before: any override on a deal let every later order of that deal through.
  describe('an override covers the order value it was given for', () => {
    /** A deal held for a 22,600.00 order, overridden by Finance. */
    async function overriddenDeal() {
      await setLimit('100000.00');
      await openItem('debit', 'NPR', '90000.00');
      const q = await accepted({ unitPrice: '20000.00' });
      asFinance();
      const given = CreditHoldDtoSchema.parse(await overrideOf(q, 'Director approved the order'));
      expect(given).toMatchObject({
        overrideCovers: true,
        override: { orderValue: '22600.00' },
      });
      current.grants = grantsOf('sales');
      current.userId = undefined;
      return q;
    }

    const setRecordedValue = (opportunityId: string, value: string | null) =>
      withTx(db, scopeA, systemActor('test'), (tx) =>
        tx
          .update(opportunities)
          .set({ creditOverrideOrderValue: value })
          .where(eq(opportunities.id, opportunityId)),
      );

    it('refuses a bigger order than the override was for, and a new override replaces the old one', async () => {
      const q = await overriddenDeal();
      // The deal's order is now worth more than the 5,000.00 the override was given for.
      await setRecordedValue(q.opportunityId, '5000.00');
      expect((await flagAndPage(q.opportunityId)).flag).toEqual({
        held: true,
        overridden: false,
        ordered: false,
      });
      expect(await holdOf(confirm(q))).toMatchObject({
        status: 409,
        body: { code: 'credit_hold' },
      });
      expect(await orderStatuses(q.id)).toEqual(['draft']);

      asFinance();
      expect(CreditHoldDtoSchema.parse(await credit.get(q.opportunityId))).toMatchObject({
        held: true,
        overrideCovers: false,
        override: { orderValue: '5000.00' },
      });
      const renewed = CreditHoldDtoSchema.parse(
        await overrideOf(q, 'Approved again for the bigger order'),
      );
      expect(renewed).toMatchObject({
        overrideCovers: true,
        override: { reason: 'Approved again for the bigger order', orderValue: '22600.00' },
      });
      const { rows } = await ownerPool.query<{
        before: { creditOverrideOrderValue: string | null };
        after: { creditOverrideOrderValue: string | null };
      }>(
        `SELECT before, after FROM audit.audit_events
          WHERE tenant_id = $1 AND action = 'opportunity.credit_overridden' AND entity_id = $2
          ORDER BY id`,
        [f.tenantId, q.opportunityId],
      );
      expect(rows.map((r) => r.after.creditOverrideOrderValue)).toEqual(['22600.00', '22600.00']);
      expect(rows[1]!.before.creditOverrideOrderValue).toBe('5000.00');

      current.grants = grantsOf('sales');
      current.userId = undefined;
      expect(parsed(await confirm(q)).order.status).toBe('confirmed');
    });

    it("refuses an override given for another order value than the deal's order has now", async () => {
      await setLimit('100000.00');
      await openItem('debit', 'NPR', '90000.00');
      const q = await accepted({ unitPrice: '20000.00' });
      asFinance();
      // Finance reviewed an order of 5,000.00; the order is 22,600.00 by the time the override arrives.
      expect(await statusOf(overrideOf(q, 'Reviewed the small order', '5000.00'))).toEqual({
        status: 409,
        code: 'conflict',
      });
      expect((await flagAndPage(q.opportunityId)).flag?.overridden).toBe(false);
      const given = CreditHoldDtoSchema.parse(
        await overrideOf(q, 'Reviewed the order of 22,600.00', '22600.00'),
      );
      expect(given).toMatchObject({ overrideCovers: true, override: { orderValue: '22600.00' } });
    });

    it('answers 409 to a repeat override for another order value, and a repeat at the same value with the override as it stands (R5 FX5)', async () => {
      const q = await overriddenDeal();
      asFinance();
      // The override covers 22,600.00; a second one claiming Finance reviewed 5,000.00 has not reviewed this order.
      expect(await statusOf(overrideOf(q, 'Reviewed the small order', '5000.00'))).toEqual({
        status: 409,
        code: 'conflict',
      });
      const again = CreditHoldDtoSchema.parse(
        await overrideOf(q, 'Approved the same order again', '22600.00'),
      );
      expect(again).toMatchObject({
        overrideCovers: true,
        override: { reason: 'Director approved the order', orderValue: '22600.00' },
      });
      const { rows } = await ownerPool.query(
        `SELECT 1 FROM audit.audit_events
          WHERE tenant_id = $1 AND action = 'opportunity.credit_overridden' AND entity_id = $2`,
        [f.tenantId, q.opportunityId],
      );
      expect(rows).toHaveLength(1);
    });

    it('treats an override with no recorded value as covering nothing', async () => {
      const q = await overriddenDeal();
      await setRecordedValue(q.opportunityId, null);
      expect(await holdOf(confirm(q))).toMatchObject({
        status: 409,
        body: { code: 'credit_hold' },
      });
      asFinance();
      await overrideOf(q, 'Approved again');
      current.grants = grantsOf('sales');
      current.userId = undefined;
      expect(parsed(await confirm(q)).order.status).toBe('confirmed');
    });
  });

  // R5 FU10 (FU4 Q1). Before: an override covered any order of the deal at or below the value it was given for,
  // whatever its quotation version, and an override with no recorded version still covered.
  describe('an override covers exactly one quotation version and order value', () => {
    /** A customer at 90,000.00 of a 100,000.00 limit, with an accepted 22,600.00 quotation: held. */
    async function heldDeal() {
      await setLimit('100000.00');
      await openItem('debit', 'NPR', '90000.00');
      return accepted({ unitPrice: '20000.00' });
    }

    const asSales = () => {
      current.grants = grantsOf('sales');
      current.userId = undefined;
    };

    const overrideRow = async (opportunityId: string) => {
      const [row] = await db
        .select({
          versionId: opportunities.creditOverrideQuotationVersionId,
          orderValue: opportunities.creditOverrideOrderValue,
        })
        .from(opportunities)
        .where(eq(opportunities.id, opportunityId));
      return row!;
    };

    /** Points the deal's override at `versionId` (and `orderValue`), as if it was given for that order. */
    const setOverrideTarget = (
      opportunityId: string,
      versionId: string | null,
      orderValue = '22600.00',
    ) =>
      withTx(db, scopeA, systemActor('test'), (tx) =>
        tx
          .update(opportunities)
          .set({
            creditOverrideQuotationVersionId: versionId,
            creditOverrideOrderValue: orderValue,
          })
          .where(eq(opportunities.id, opportunityId)),
      );

    it('ties the override to the version, names it in the refusal and the page, and needs a new one once that version is ordered', async () => {
      try {
        const q = await heldDeal();
        asSales();
        expect(await holdOf(confirm(q))).toMatchObject({
          status: 409,
          body: {
            code: 'credit_hold',
            details: { opportunityId: q.opportunityId, quotationVersionId: q.currentVersionId },
          },
        });
        asFinance();
        expect(CreditHoldDtoSchema.parse(await credit.get(q.opportunityId))).toMatchObject({
          held: true,
          orderValue: '22600.00',
          pendingQuotationVersionId: q.currentVersionId,
          overrideCovers: false,
        });
        const given = CreditHoldDtoSchema.parse(await overrideOf(q, 'Director approved'));
        expect(given).toMatchObject({
          pendingQuotationVersionId: q.currentVersionId,
          overrideCovers: true,
          override: { orderValue: '22600.00', quotationVersionId: q.currentVersionId },
        });
        expect(await overrideRow(q.opportunityId)).toEqual({
          versionId: q.currentVersionId,
          orderValue: '22600.00',
        });
        const { rows } = await ownerPool.query<{
          before: Record<string, unknown>;
          after: Record<string, unknown>;
        }>(
          `SELECT before, after FROM audit.audit_events
            WHERE tenant_id = $1 AND action = 'opportunity.credit_overridden' AND entity_id = $2`,
          [f.tenantId, q.opportunityId],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]!.before).toMatchObject({ creditOverrideQuotationVersionId: null });
        expect(rows[0]!.after).toMatchObject({
          creditOverrideQuotationVersionId: q.currentVersionId,
        });

        asSales();
        expect(parsed(await confirm(q)).order.status).toBe('confirmed');
        // Ordered: nothing is pending on the deal, so the override covers nothing more, and the version cannot be
        // overridden again.
        asFinance();
        expect(CreditHoldDtoSchema.parse(await credit.get(q.opportunityId))).toMatchObject({
          orderValue: '0.00',
          pendingQuotationVersionId: null,
          overrideCovers: false,
        });
        expect(await statusOf(overrideOf(q, 'Again'))).toEqual({ status: 409, code: 'conflict' });
      } finally {
        await setLimit(null);
      }
    });

    it('holds another version of the deal at the same value until it has its own override', async () => {
      try {
        const q = await heldDeal();
        const other = await accepted({ unitPrice: '20000.00' });
        asFinance();
        await overrideOf(q, 'Director approved');
        // The deal's override was given for another version (a first order on the deal, or an earlier version of
        // the quotation) at the same 22,600.00: the real flow lets a won deal accept only one version, so the
        // override is pointed at it directly.
        await setOverrideTarget(q.opportunityId, other.currentVersionId);
        expect(CreditHoldDtoSchema.parse(await credit.get(q.opportunityId))).toMatchObject({
          pendingQuotationVersionId: q.currentVersionId,
          overrideCovers: false,
          override: { quotationVersionId: other.currentVersionId, orderValue: '22600.00' },
        });
        asSales();
        expect(await holdOf(confirm(q))).toMatchObject({
          status: 409,
          body: { code: 'credit_hold' },
        });
        expect(await orderStatuses(q.id)).toEqual(['draft']);

        asFinance();
        expect(
          CreditHoldDtoSchema.parse(await overrideOf(q, 'Approved for this version')),
        ).toMatchObject({
          overrideCovers: true,
          override: { reason: 'Approved for this version', quotationVersionId: q.currentVersionId },
        });
        asSales();
        expect(parsed(await confirm(q)).order.status).toBe('confirmed');
      } finally {
        await setLimit(null);
      }
    });

    it('fails closed for an override with no recorded version, and for a smaller order than it was given for', async () => {
      try {
        const q = await heldDeal();
        asFinance();
        await overrideOf(q, 'Director approved');
        await setOverrideTarget(q.opportunityId, null);
        expect(CreditHoldDtoSchema.parse(await credit.get(q.opportunityId))).toMatchObject({
          overrideCovers: false,
          override: { quotationVersionId: null },
        });
        asSales();
        expect(await holdOf(confirm(q))).toMatchObject({
          status: 409,
          body: { code: 'credit_hold' },
        });
        // Given for this version at 30,000.00: the order of 22,600.00 is not the order reviewed.
        await setOverrideTarget(q.opportunityId, q.currentVersionId, '30000.00');
        expect(await holdOf(confirm(q))).toMatchObject({
          status: 409,
          body: { code: 'credit_hold' },
        });
        expect(await orderStatuses(q.id)).toEqual(['draft']);
      } finally {
        await setLimit(null);
      }
    });

    it("answers 404 for a version of another deal and 409 for an order value the version's order does not have", async () => {
      try {
        const q = await heldDeal();
        const other = await accepted({ unitPrice: '20000.00' });
        asFinance();
        expect(
          await statusOf(
            credit.override(q.opportunityId, {
              reason: 'Wrong deal',
              quotationVersionId: other.currentVersionId,
              orderValue: '22600.00',
            }),
          ),
        ).toEqual({ status: 404, code: 'not_found' });
        expect(await statusOf(overrideOf(q, 'Reviewed another value', '22600.01'))).toEqual({
          status: 409,
          code: 'conflict',
        });
        expect(await overrideRow(q.opportunityId)).toEqual({ versionId: null, orderValue: null });
      } finally {
        await setLimit(null);
      }
    });
  });
});

// ---------------------------------------------------------------------------------------- C28

/** `seedDocument` with one clean version, as a scanned upload leaves it. */
async function cleanDocument(owner: { ownerType: string; ownerId: string }): Promise<string> {
  const id = await seedDocument(scopeA, owner);
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.insert(documentVersions).values({
      ...scopeA,
      documentId: id,
      version: 1,
      filename: 'evidence.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1024,
      storageKey: `${scopeA.tenantId}/${randomUUID()}`,
      status: 'clean',
    }),
  );
  return id;
}

/** The portal row of a file the customer uploaded to the version (migration 0890). */
async function portalFile(
  q: QuotationDto,
  documentId: string,
  kind: EvidenceKindName,
): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.insert(quotationEvidenceFiles).values({
      ...scopeA,
      versionId: q.currentVersionId,
      documentId,
      kind,
      uploadedBy: f.ownerUserId,
    }),
  );
}

describe('portal evidence files (C28)', () => {
  it('files each portal document under the kind the customer chose', async () => {
    await setPolicy('both');
    const q = await portalAcceptedQuotation();
    const owner = { ownerType: 'evidence', ownerId: q.currentVersionId };
    const contract = await seedDocument(scopeA, owner);
    const po = await seedDocument(scopeA, owner);
    await portalFile(q, contract, 'contract');
    await portalFile(q, po, 'purchase_order');
    await confirmEvidence(q, { evidenceKinds: ['contract', 'purchase_order'] });

    const detail = parsed(await confirm(q));
    // Filed in one transaction, so they share createdAt: compare without order.
    expect(detail.evidence).toHaveLength(2);
    expect(detail.evidence).toEqual(
      expect.arrayContaining([
        { documentId: contract, kind: 'contract' },
        { documentId: po, kind: 'purchase_order' },
      ]),
    );
  });

  it('still files a staff file under the first kind the policy asks for', async () => {
    const q = await acceptedQuotation();
    const named = await uploadToVersion(q.currentVersionId);
    const po = await seedDocument(scopeA, { ownerType: 'evidence', ownerId: q.currentVersionId });
    await portalFile(q, po, 'purchase_order');

    const detail = parsed(await confirm(q, [named]));
    expect(detail.evidence).toHaveLength(2);
    expect(detail.evidence).toEqual(
      expect.arrayContaining([
        { documentId: named, kind: 'signed_quote' },
        { documentId: po, kind: 'purchase_order' },
      ]),
    );
  });
});
