// Integration tests of SalesOrdersService.markBillableFromDelivery (P5-U3 S1, D-P5-06) on a real Postgres
// (Testcontainers, needs Docker in WSL). Real: migrations as bos_owner, queries as bos_app (0020's checks and the
// deferred schedule-sum trigger run), AuditService, LedgerService, the idempotency table; orders are confirmed from a
// quotation accepted by the real RecordOutcomeService, as sales-orders.integration.test.ts does (its setup is copied
// here, trimmed). Faked: the request context, notify (a spy) and authz.assert (the real pure can()).
// The seam runs in the caller's transaction, so each call opens one withTx, as the projects module will.
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/sales-orders.delivery-billing.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type MarkBillableFromDelivery,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  billingScheduleLines,
  documents,
  documentVersions,
  opportunities,
  salesOrders,
} from '@bos/db';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../platform/settings/currency-enabled';
import type { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { LedgerService } from '../ledger/ledger.service';
import { LeadLostReasonsService } from '../leads/lost-reasons.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { DraftingService } from '../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../quotations/outcome/record-outcome.service';
import { PricingService } from '../quotations/pricing/pricing.service';
import { SalesOrdersService } from './sales-orders.service';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-20T20:00:00Z');
const DECIDED_ON = '2026-11-21';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let drafting: DraftingService;
let recorder: RecordOutcomeService;
let opportunitiesService: OpportunitiesService;
let service: SalesOrdersService;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { scope: TxScope; grants: Map<Permission, Scope> } = {
  scope: { tenantId: '', organizationId: '' },
  grants: grantsOf('sales'),
};
const principalNow = (): Principal => ({
  userId: f.ownerUserId,
  zitadelUserId: `z-${f.ownerUserId}`,
  ...current.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants: current.grants,
});
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: f.ownerUserId, correlationId: 'test-corr' },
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
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  current.scope = scopeA;
  const audit = new AuditService(db);
  const settings = new SettingsService(db);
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
  const outcomes = new QuotationOutcomeService(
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
    undefined,
    notify as unknown as NotifyService,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  current.scope = scopeA;
  current.grants = grantsOf('sales');
  notify.notifyRole.mockClear();
  notify.notifyUser.mockClear();
});

// ---------------------------------------------------------------------------------------- helpers

const SYSTEM = systemActor('p5-delivery-test');
const staffActor = (): Actor => ({ kind: 'user', id: f.ownerUserId, correlationId: 'test-staff' });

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

async function seedOpportunity(): Promise<string> {
  const [row] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .insert(opportunities)
      .values({
        ...scopeA,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name: 'Acme platform',
        customerId: f.customerPartyId,
        ownerUserId: f.ownerUserId,
        stage: 'qualified',
      })
      .returning({ id: opportunities.id }),
  );
  return row!.id;
}

/** A 5,045,450.00 quotation accepted by staff with a signed quote: its draft order has the 60/20/20 schedule. */
async function acceptedQuotation(): Promise<QuotationDto> {
  const opportunityId = await seedOpportunity();
  const q = await drafting.create(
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
          unitPrice: '4465000.00',
          taxCodeId: f.taxCodeVat13Id,
        },
      ],
    },
    `create-${randomUUID()}`,
  );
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
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.quotation_versions WHERE id = $1',
    [versionId],
  );
  await recorder.record(
    q.id,
    versionId,
    {
      outcome: 'accepted',
      decidedOn: DECIDED_ON,
      evidenceKinds: ['signed_quote'],
      expectedVersion: rows[0]!.version,
    },
    `accept-${randomUUID()}`,
  );
  return q;
}

/** A confirmed order (Accountant confirms); its seq 1 advance line is billable, seq 2 and 3 are planned. */
async function confirmedOrderId(): Promise<string> {
  const q = await acceptedQuotation();
  current.grants = grantsOf('accountant');
  const detail = await service.confirmFromQuotation(
    { quotationVersionId: q.currentVersionId, evidenceDocumentIds: [] },
    `so-${randomUUID()}`,
  );
  current.grants = grantsOf('sales');
  return detail.order.id;
}

const orderRow = async (id: string) =>
  (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0]!;
const lineRows = (orderId: string) =>
  db
    .select()
    .from(billingScheduleLines)
    .where(eq(billingScheduleLines.salesOrderId, orderId))
    .orderBy(asc(billingScheduleLines.seq));
const lineBySeq = async (orderId: string, seq: number) =>
  (await lineRows(orderId)).find((l) => l.seq === seq)!;

/** A kernel document of `scope` as the projects module files sign-off evidence (owner: a milestone). */
async function seedDocument(
  scope: TxScope = scopeA,
  versionStatus: 'clean' | 'infected' | 'quarantined' | null = 'clean',
): Promise<string> {
  const [row] = await withTx(db, scope, systemActor('test'), (tx) =>
    tx
      .insert(documents)
      .values({ ...scope, ownerType: 'project_milestone', ownerId: randomUUID() })
      .returning({ id: documents.id }),
  );
  if (versionStatus !== null) {
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.insert(documentVersions).values({
        ...scope,
        documentId: row!.id,
        version: 1,
        filename: 'sign-off.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
        storageKey: `${scope.tenantId}/${randomUUID()}`,
        status: versionStatus,
      }),
    );
  }
  return row!.id;
}

/** An approval request of `documentType` in `status`, seeded as the owner (with its workflow definition). */
async function seedRequest(
  documentType: string,
  status: 'approved' | 'pending',
  scope: TxScope = scopeA,
  documentId: string = randomUUID(),
): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const { rows: def } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`wf-${randomUUID()}`}, 'Test',
                  ${`test-${randomUUID()}`})
          RETURNING id`,
    );
    const { rows: ver } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, spec)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${def[0]!.id}, 1, '{}')
          RETURNING id`,
    );
    const decidedAt = status === 'pending' ? null : NOW.toISOString();
    const { rows: req } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.approval_requests (tenant_id, organization_id, definition_id, workflow_version_id,
            document_type, document_id, document_number, title, snapshot, snapshot_sha256, facts,
            requester_user_id, sod_user_ids, status, current_seq, decided_at)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${def[0]!.id}, ${ver[0]!.id}, ${documentType},
                  ${documentId}, 'WAIVER-1', 'Waiver', '{}', sha256('snapshot'::bytea), '{}',
                  ${f.ownerUserId}, ${`{${f.ownerUserId}}`}::uuid[], ${status}, 1, ${decidedAt}::timestamptz)
          RETURNING id`,
    );
    return req[0]!.id;
  });
}

/** A manual project of `scope` for the fixture customer, optionally delivering `salesOrderId`. */
async function seedProject(scope: TxScope = scopeA, salesOrderId: string | null = null) {
  const [row] = await withTx(db, scope, systemActor('test'), async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.projects (tenant_id, organization_id, code, name, origin, type, customer_party_id,
            project_manager_user_id, manual_reason, sales_order_id)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`PRJ-${randomUUID().slice(0, 8)}`}, 'Rollout',
                  'manual', 'software', ${f.customerPartyId}, ${f.ownerUserId}, 'No handover yet',
                  ${salesOrderId}::uuid)
          RETURNING id`,
    );
    return rows;
  });
  return row!.id;
}

/**
 * A milestone of `projectId`: a billing one naming schedule line `seq` of `salesOrderId` (the project's own order),
 * or an internal one when `salesOrderId` is null.
 */
async function seedMilestone(
  projectId: string,
  salesOrderId: string | null,
  seq: number | null,
  scope: TxScope = scopeA,
): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.project_milestones (tenant_id, organization_id, project_id, seq, title, sales_order_id,
            sales_order_schedule_line_seq, billing_status)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${projectId},
                  (SELECT coalesce(max(seq), 0) + 1 FROM app.project_milestones WHERE project_id = ${projectId}),
                  'Go live', ${salesOrderId}::uuid, ${seq}::integer,
                  ${salesOrderId === null ? 'not_billing' : 'pending'})
          RETURNING id`,
    );
    return rows[0]!.id;
  });
}

/** The project delivering `orderId` and its billing milestone on schedule line `seq` (what the caller passes). */
async function seedBillingMilestone(
  orderId: string,
  seq = 2,
): Promise<{ projectId: string; milestoneId: string }> {
  const projectId = await seedProject(scopeA, orderId);
  const milestoneId = await seedMilestone(projectId, orderId, seq);
  return { projectId, milestoneId };
}

/**
 * A draft UAT session (of `link.milestoneId` when given) of `link.projectId` (a new project when absent) with a
 * pending waiver on it (no request named yet, so the deferred observation-count trigger stays quiet), and an
 * APPROVED uat_waiver request whose document is that waiver.
 */
async function seedProjectWaiver(
  link: { projectId: string; milestoneId?: string | null } | null = null,
  scope: TxScope = scopeA,
): Promise<{ projectId: string; requestId: string }> {
  const projectId = link?.projectId ?? (await seedProject(scope));
  const milestoneId = link?.milestoneId ?? null;
  const waiverId = await withTx(db, scope, systemActor('test'), async (tx) => {
    const { rows: session } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.uat_sessions (tenant_id, organization_id, project_id, milestone_id, title)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${projectId}, ${milestoneId}::uuid, 'UAT round 1')
          RETURNING id`,
    );
    const { rows: waiver } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.uat_waivers (tenant_id, organization_id, project_id, uat_session_id, reason, amount_npr,
            critical_count, requested_by)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${projectId}, ${session[0]!.id},
                  'Go live with the known defect', 0, 1, ${f.ownerUserId})
          RETURNING id`,
    );
    return waiver[0]!.id;
  });
  const requestId = await seedRequest('uat_waiver', 'approved', scope, waiverId);
  return { projectId, requestId };
}

/** The Finance bell notices this seam asked for (accept and confirm notify other roles through the same spy). */
const deliveryNotices = () =>
  notify.notifyRole.mock.calls.filter((call) => {
    const n = (call as unknown[])[2] as { dedupeKey?: string } | undefined;
    return n?.dedupeKey?.startsWith('sales_order.delivery_billable:') === true;
  });

const auditRows = async (orderId: string) =>
  (
    await ownerPool.query<{ actor_kind: string; meta: unknown; after: unknown }>(
      `SELECT actor_kind, meta, after FROM audit.audit_events
        WHERE action = 'sales_order.line_billable_from_delivery' AND entity_id = $1`,
      [orderId],
    )
  ).rows;

/** A body for `salesOrderId`; its project and milestone ids are random unless overridden (see seedBillingMilestone). */
const input = (
  salesOrderId: string,
  overrides: Partial<MarkBillableFromDelivery> = {},
): MarkBillableFromDelivery => ({
  salesOrderId,
  scheduleLineSeq: 2,
  projectId: randomUUID(),
  milestoneId: randomUUID(),
  trigger: 'milestone_sign_off',
  evidenceDocumentIds: [],
  waiverApprovalRequestId: null,
  idempotencyKey: `deliv-${randomUUID()}`,
  ...overrides,
});

/** The seam as the projects module calls it: in its own transaction, as `actor`. */
const markFromDelivery = (body: MarkBillableFromDelivery, actor: Actor = SYSTEM, scope = scopeA) =>
  withTx(db, scope, actor, (tx) => service.markBillableFromDelivery(tx, scope, actor, body));

// ------------------------------------------------------------------------------------------ tests

describe('SalesOrdersService.markBillableFromDelivery', () => {
  it('marks a planned line billable with the first evidence id, bumps the order version, audits and notifies Finance', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const before = await orderRow(orderId);
    const docA = await seedDocument(scopeA, 'clean');
    const docB = await seedDocument();
    const body = input(orderId, { ...link, evidenceDocumentIds: [docA, docB] });

    const result = await markFromDelivery(body);
    expect(result).toEqual({
      salesOrderId: orderId,
      scheduleLineSeq: 2,
      status: 'billable',
      replayed: false,
    });
    const line = await lineBySeq(orderId, 2);
    expect(line).toMatchObject({
      status: 'billable',
      billableEvidenceDocumentId: docA,
      // A system actor is recorded as nobody (the column is a user FK).
      billableMarkedBy: null,
      billableMarkedAt: NOW,
    });
    expect((await lineBySeq(orderId, 3)).status).toBe('planned');
    expect((await orderRow(orderId)).version).toBe(before.version + 1);

    const audits = await auditRows(orderId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_kind: 'system',
      meta: {
        projectId: body.projectId,
        milestoneId: body.milestoneId,
        trigger: 'milestone_sign_off',
      },
      after: { lineId: line.id, status: 'billable', evidenceDocumentId: docA },
    });

    const notices = deliveryNotices();
    expect(notices).toHaveLength(1);
    expect((notices[0] as unknown[]).slice(1)).toEqual([
      'finance',
      expect.objectContaining({
        link: `/sales-orders/${orderId}`,
        dedupeKey: `sales_order.delivery_billable:${line.id}`,
      }),
    ]);
    // Never drafts an invoice.
    expect((await lineBySeq(orderId, 2)).invoiceId).toBeNull();
    const { rows: invoiceCount } = await ownerPool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.invoices WHERE sales_order_id = $1',
      [orderId],
    );
    expect(invoiceCount[0]!.n).toBe(0);
  });

  it('records a staff actor as the one who marked the line', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const doc = await seedDocument();
    await markFromDelivery(input(orderId, { ...link, evidenceDocumentIds: [doc] }), staffActor());
    expect((await lineBySeq(orderId, 2)).billableMarkedBy).toBe(f.ownerUserId);
  });

  it('refuses a milestone that is not this project’s billing milestone on this line (422) and changes nothing', async () => {
    const orderId = await confirmedOrderId();
    const ours = await seedBillingMilestone(orderId);
    const ourOtherLine = await seedMilestone(ours.projectId, orderId, 3);
    const ourInternal = await seedMilestone(ours.projectId, null, null);
    const otherProject = await seedProject();
    const theirMilestone = await seedMilestone(otherProject, null, null);
    const doc = await seedDocument();
    const before = await orderRow(orderId);
    const cases: Partial<MarkBillableFromDelivery>[] = [
      // A milestone of another project, claimed for ours.
      { projectId: ours.projectId, milestoneId: theirMilestone },
      // Our milestone, claimed by another project.
      { projectId: otherProject, milestoneId: ours.milestoneId },
      // Our milestone of another schedule line, and an internal one.
      { projectId: ours.projectId, milestoneId: ourOtherLine },
      { projectId: ours.projectId, milestoneId: ourInternal },
      // An unknown milestone, and an unknown project.
      { projectId: ours.projectId, milestoneId: randomUUID() },
      { projectId: randomUUID(), milestoneId: ours.milestoneId },
    ];
    for (const ids of cases) {
      expect(
        await statusOf(markFromDelivery(input(orderId, { ...ids, evidenceDocumentIds: [doc] }))),
      ).toEqual({ status: 422, code: 'milestone_not_linked' });
    }
    expect(await lineBySeq(orderId, 2)).toMatchObject({
      status: 'planned',
      billableMarkedAt: null,
    });
    expect((await orderRow(orderId)).version).toBe(before.version);
    expect(await auditRows(orderId)).toHaveLength(0);
    expect(deliveryNotices()).toHaveLength(0);
  });

  it('refuses evidence that is missing, removed, of another entity or infected (422) and changes nothing', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const removed = await seedDocument();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.update(documents).set({ removedAt: NOW }).where(eq(documents.id, removed)),
    );
    const cases = [
      randomUUID(),
      removed,
      await seedDocument(scopeB),
      await seedDocument(scopeA, 'infected'),
    ];
    const good = await seedDocument();
    for (const bad of cases) {
      expect(
        await statusOf(
          markFromDelivery(input(orderId, { ...link, evidenceDocumentIds: [good, bad] })),
        ),
      ).toEqual({ status: 422, code: 'invalid_evidence_document' });
    }
    expect((await lineBySeq(orderId, 2)).status).toBe('planned');
    expect((await orderRow(orderId)).version).toBe(1);
    expect(await auditRows(orderId)).toHaveLength(0);
    expect(deliveryNotices()).toHaveLength(0);
  });

  it('refuses an infected document named by an upper-case id (422) and changes nothing', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const infected = (await seedDocument(scopeA, 'infected')).toUpperCase();
    const good = await seedDocument(scopeA, 'clean');
    for (const ids of [[infected], [good.toUpperCase(), infected], [infected, infected]]) {
      expect(
        await statusOf(markFromDelivery(input(orderId, { ...link, evidenceDocumentIds: ids }))),
      ).toEqual({ status: 422, code: 'invalid_evidence_document' });
    }
    expect(await lineBySeq(orderId, 2)).toMatchObject({
      status: 'planned',
      billableEvidenceDocumentId: null,
    });
    expect((await orderRow(orderId)).version).toBe(1);
    expect(await auditRows(orderId)).toHaveLength(0);
    expect(deliveryNotices()).toHaveLength(0);
  });

  it('refuses evidence still being scanned or never uploaded (422 attachment_not_clean) and changes nothing', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const cases = [
      await seedDocument(scopeA, 'quarantined'),
      await seedDocument(scopeA, null),
    ];
    const good = await seedDocument();

    for (const bad of cases) {
      expect(
        await statusOf(
          markFromDelivery(input(orderId, { ...link, evidenceDocumentIds: [good, bad] })),
        ),
      ).toEqual({ status: 422, code: 'attachment_not_clean' });
    }

    expect(await lineBySeq(orderId, 2)).toMatchObject({
      status: 'planned',
      billableEvidenceDocumentId: null,
    });
    expect((await orderRow(orderId)).version).toBe(1);
    expect(await auditRows(orderId)).toHaveLength(0);
    expect(deliveryNotices()).toHaveLength(0);
  });

  it('refuses a sign-off without evidence through the contract (400)', async () => {
    const orderId = await confirmedOrderId();
    expect(await statusOf(markFromDelivery(input(orderId)))).toEqual({
      status: 400,
      code: 'invalid_request',
    });
    expect((await lineBySeq(orderId, 2)).status).toBe('planned');
  });

  it('refuses an order that is not confirmed (409 sales_order_not_open)', async () => {
    const q = await acceptedQuotation();
    const [draft] = await db.select().from(salesOrders).where(eq(salesOrders.quotationId, q.id));
    expect(draft!.status).toBe('draft');
    expect((await lineRows(draft!.id)).length).toBeGreaterThan(1);
    const doc = await seedDocument();
    expect(
      await statusOf(markFromDelivery(input(draft!.id, { evidenceDocumentIds: [doc] }))),
    ).toEqual({ status: 409, code: 'sales_order_not_open' });
  });

  it('answers 404 to an unknown seq, an unknown order and an order of another entity', async () => {
    const orderId = await confirmedOrderId();
    const doc = await seedDocument();
    expect(
      await statusOf(
        markFromDelivery(input(orderId, { scheduleLineSeq: 99, evidenceDocumentIds: [doc] })),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(
      await statusOf(markFromDelivery(input(randomUUID(), { evidenceDocumentIds: [doc] }))),
    ).toEqual({ status: 404, code: 'not_found' });
    expect(
      await statusOf(
        markFromDelivery(input(orderId, { evidenceDocumentIds: [doc] }), SYSTEM, scopeB),
      ),
    ).toEqual({ status: 404, code: 'not_found' });
  });

  it('replays the same key and body without a second bump, audit row or notice', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const doc = await seedDocument();
    const body = input(orderId, { ...link, evidenceDocumentIds: [doc] });
    const first = await markFromDelivery(body);
    const again = await markFromDelivery(body);
    expect(first.replayed).toBe(false);
    expect(again).toEqual({ ...first, replayed: true });
    expect((await orderRow(orderId)).version).toBe(2);
    expect(await auditRows(orderId)).toHaveLength(1);
    expect(deliveryNotices()).toHaveLength(1);
  });

  it('replays the key under another actor (and its upper-case form) with the first result, once', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const doc = await seedDocument();
    const body = input(orderId, {
      ...link,
      evidenceDocumentIds: [doc],
      idempotencyKey: randomUUID(),
    });
    const first = await markFromDelivery(body, SYSTEM);
    expect(first.replayed).toBe(false);
    expect(await markFromDelivery(body, staffActor())).toEqual({ ...first, replayed: true });
    expect(
      await markFromDelivery(
        {
          ...body,
          salesOrderId: orderId.toUpperCase(),
          evidenceDocumentIds: [doc.toUpperCase()],
          idempotencyKey: body.idempotencyKey.toUpperCase(),
        },
        systemActor('p5-delivery-other'),
      ),
    ).toEqual({ ...first, replayed: true });
    expect((await orderRow(orderId)).version).toBe(2);
    expect(await auditRows(orderId)).toHaveLength(1);
    expect(deliveryNotices()).toHaveLength(1);
    expect(await lineBySeq(orderId, 2)).toMatchObject({
      status: 'billable',
      billableMarkedBy: null,
    });

    // The same key with another body is refused, whoever sends it.
    const other = await seedDocument();
    expect(
      await statusOf(
        markFromDelivery(
          { ...body, evidenceDocumentIds: [other] },
          systemActor('p5-delivery-third'),
        ),
      ),
    ).toEqual({ status: 422, code: 'idempotency_key_reused' });
    expect((await orderRow(orderId)).version).toBe(2);
  });

  /** Two confirmed orders, each with its own billing milestone and clean evidence, and one body per order. */
  async function twoOrdersOneKey(key: string) {
    const bodies: MarkBillableFromDelivery[] = [];
    for (let i = 0; i < 2; i += 1) {
      const orderId = await confirmedOrderId();
      const link = await seedBillingMilestone(orderId);
      const doc = await seedDocument(scopeA, 'clean');
      bodies.push(input(orderId, { ...link, evidenceDocumentIds: [doc], idempotencyKey: key }));
    }
    return bodies as [MarkBillableFromDelivery, MarkBillableFromDelivery];
  }

  /** The order of `body` was left as confirmed left it: line planned, version 1, no audit row. */
  async function expectUntouched(body: MarkBillableFromDelivery) {
    expect(await lineBySeq(body.salesOrderId, 2)).toMatchObject({
      status: 'planned',
      billableMarkedAt: null,
    });
    expect((await orderRow(body.salesOrderId)).version).toBe(1);
    expect(await auditRows(body.salesOrderId)).toHaveLength(0);
  }

  it('refuses the same key from the same actor on another order (422) and leaves that order alone', async () => {
    const [onA, onB] = await twoOrdersOneKey(`deliv-${randomUUID()}`);
    expect((await markFromDelivery(onA, SYSTEM)).replayed).toBe(false);
    expect(await statusOf(markFromDelivery(onB, SYSTEM))).toEqual({
      status: 422,
      code: 'idempotency_key_reused',
    });
    await expectUntouched(onB);
    expect(deliveryNotices()).toHaveLength(1);
  });

  it('refuses the same key from another actor on another order (422) and leaves that order alone', async () => {
    const [onA, onB] = await twoOrdersOneKey(randomUUID());
    expect((await markFromDelivery(onA, SYSTEM)).replayed).toBe(false);
    expect(
      await statusOf(
        markFromDelivery(
          { ...onB, idempotencyKey: onB.idempotencyKey.toUpperCase() },
          staffActor(),
        ),
      ),
    ).toEqual({ status: 422, code: 'idempotency_key_reused' });
    await expectUntouched(onB);
    expect(deliveryNotices()).toHaveLength(1);
  });

  it('applies exactly one of two concurrent calls with one key on two orders', async () => {
    const key = `deliv-${randomUUID()}`;
    const bodies = await twoOrdersOneKey(key);
    const actors = [SYSTEM, staffActor()];
    // Hold the key lock so both calls are in flight at once. 'lazy' keeps withTx from taking the tenant audit-chain
    // lock first, which would serialise the two calls before they reach the key lock.
    const holder = await ownerPool.connect();
    let calls: Promise<PromiseSettledResult<unknown>[]> | undefined;
    let waiting = 0;
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('delivery_billing:' || $1::uuid::text || ':' || $2::text, 0))`,
        [scopeA.tenantId, key],
      );
      let settled = false;
      calls = Promise.allSettled(
        bodies.map((body, i) =>
          withTx(
            db,
            scopeA,
            actors[i]!,
            (tx) => service.markBillableFromDelivery(tx, scopeA, actors[i]!, body),
            { audit: 'lazy' },
          ),
        ),
      ).then((results) => {
        settled = true;
        return results;
      });
      // Wait for a signal, not a clock: both calls blocked on the key lock, or both finished (the old code).
      while (waiting < 2 && !settled) {
        const { rows } = await appPool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE '%delivery_billing:%'`,
        );
        waiting = rows[0]!.n;
        if (waiting < 2) await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      await holder.query('COMMIT');
      holder.release();
    }
    const results = await calls;
    expect(waiting, 'both calls should wait on the key lock').toBe(2);
    const applied = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected');
    expect(applied).toHaveLength(1);
    expect((applied[0] as PromiseFulfilledResult<{ replayed: boolean }>).value.replayed).toBe(
      false,
    );
    expect(refused).toHaveLength(1);
    const reason = (refused[0] as PromiseRejectedResult).reason as HttpException;
    expect(reason).toBeInstanceOf(HttpException);
    expect({
      status: reason.getStatus(),
      code: (reason.getResponse() as { code?: unknown }).code,
    }).toEqual({ status: 422, code: 'idempotency_key_reused' });
    const versions = await Promise.all(
      bodies.map(async (b) => (await orderRow(b.salesOrderId)).version),
    );
    expect(versions.sort()).toEqual([1, 2]);
    expect(deliveryNotices()).toHaveLength(1);
  });

  it('refuses a line already billable under another key (409 schedule_line_not_planned)', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const doc = await seedDocument();
    await markFromDelivery(input(orderId, { ...link, evidenceDocumentIds: [doc] }));
    expect(
      await statusOf(markFromDelivery(input(orderId, { ...link, evidenceDocumentIds: [doc] }))),
    ).toEqual({ status: 409, code: 'schedule_line_not_planned' });
    // The advance line (seq 1) is billable from the confirm already.
    expect(
      await statusOf(
        markFromDelivery(input(orderId, { scheduleLineSeq: 1, evidenceDocumentIds: [doc] })),
      ),
    ).toEqual({ status: 409, code: 'schedule_line_not_planned' });
    expect((await orderRow(orderId)).version).toBe(2);
  });

  it('takes the waiver trigger only with an APPROVED uat_waiver request of this entity, with no evidence', async () => {
    const orderId = await confirmedOrderId();
    const link = await seedBillingMilestone(orderId);
    const refused = [
      await seedRequest('uat_waiver', 'pending'),
      await seedRequest('change_request', 'approved'),
      await seedRequest('uat_waiver', 'approved', scopeB),
      randomUUID(),
    ];
    for (const requestId of refused) {
      expect(
        await statusOf(
          markFromDelivery(
            input(orderId, {
              ...link,
              trigger: 'waiver_approved',
              waiverApprovalRequestId: requestId,
            }),
          ),
        ),
      ).toEqual({ status: 422, code: 'waiver_not_approved' });
    }
    expect((await lineBySeq(orderId, 2)).status).toBe('planned');

    const { requestId: approved } = await seedProjectWaiver(link);
    const body = input(orderId, {
      ...link,
      trigger: 'waiver_approved',
      waiverApprovalRequestId: approved,
    });
    expect(await markFromDelivery(body)).toMatchObject({ status: 'billable', replayed: false });
    expect(await lineBySeq(orderId, 2)).toMatchObject({
      status: 'billable',
      billableEvidenceDocumentId: null,
    });
    expect((await auditRows(orderId))[0]).toMatchObject({
      meta: { trigger: 'waiver_approved' },
      after: { waiverApprovalRequestId: approved },
    });
  });

  it('refuses an approved waiver of another project or of another milestone (422) and changes nothing', async () => {
    const orderId = await confirmedOrderId();
    const ours = await seedBillingMilestone(orderId);
    const theirs = await seedProjectWaiver();
    const ourOtherMilestone = await seedMilestone(ours.projectId, null, null);
    const ourOtherMilestoneWaiver = await seedProjectWaiver({
      projectId: ours.projectId,
      milestoneId: ourOtherMilestone,
    });
    const before = await orderRow(orderId);
    const waiverBody = (overrides: Partial<MarkBillableFromDelivery>) =>
      input(orderId, { ...ours, trigger: 'waiver_approved', ...overrides });
    // Our project and milestone, with their waiver.
    expect(
      await statusOf(markFromDelivery(waiverBody({ waiverApprovalRequestId: theirs.requestId }))),
    ).toEqual({ status: 422, code: 'waiver_not_approved' });
    // Their project and waiver, pointed at our milestone and line.
    expect(
      await statusOf(
        markFromDelivery(
          waiverBody({ projectId: theirs.projectId, waiverApprovalRequestId: theirs.requestId }),
        ),
      ),
    ).toEqual({ status: 422, code: 'milestone_not_linked' });
    // A waiver of our project, but from the UAT of another milestone.
    expect(
      await statusOf(
        markFromDelivery(
          waiverBody({ waiverApprovalRequestId: ourOtherMilestoneWaiver.requestId }),
        ),
      ),
    ).toEqual({ status: 422, code: 'waiver_not_approved' });
    expect(await lineBySeq(orderId, 2)).toMatchObject({ status: 'planned' });
    expect((await orderRow(orderId)).version).toBe(before.version);
    expect(await auditRows(orderId)).toHaveLength(0);
    expect(deliveryNotices()).toHaveLength(0);
  });
});

describe('plain order delivery (C27)', () => {
  /** Turns schedule line `seq` of `orderId` into the order's delivery line. */
  const deliveryLine = (orderId: string, seq = 2) =>
    withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.billing_schedule_lines SET trigger = 'delivery' WHERE sales_order_id = ${orderId} AND seq = ${seq}`,
      ),
    );
  const plain = (orderId: string, doc: string, key = `deliv-${randomUUID()}`) =>
    input(orderId, {
      projectId: null,
      milestoneId: null,
      trigger: 'delivery_acknowledged',
      evidenceDocumentIds: [doc],
      idempotencyKey: key,
    });

  it("makes a plain order's delivery line billable from a signed delivery note", async () => {
    const orderId = await confirmedOrderId();
    await deliveryLine(orderId);
    const doc = await seedDocument(scopeA, 'clean');
    expect(await markFromDelivery(plain(orderId, doc))).toEqual({
      salesOrderId: orderId,
      scheduleLineSeq: 2,
      status: 'billable',
      replayed: false,
    });
    expect((await lineBySeq(orderId, 2)).status).toBe('billable');
    const audits = await auditRows(orderId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      meta: { trigger: 'delivery_acknowledged', projectId: null, milestoneId: null },
    });
    expect(deliveryNotices()).toHaveLength(1);
  });

  it('refuses a line that is not the delivery line', async () => {
    const orderId = await confirmedOrderId();
    const doc = await seedDocument(scopeA, 'clean');
    const before = await lineBySeq(orderId, 2);
    expect(await statusOf(markFromDelivery(plain(orderId, doc)))).toEqual({
      status: 409,
      code: 'invalid_transition',
    });
    expect(await lineBySeq(orderId, 2)).toEqual(before);
  });

  it('refuses a delivery line a project milestone bills', async () => {
    const orderId = await confirmedOrderId();
    await deliveryLine(orderId);
    await seedBillingMilestone(orderId, 2);
    const doc = await seedDocument(scopeA, 'clean');
    expect(await statusOf(markFromDelivery(plain(orderId, doc)))).toEqual({
      status: 409,
      code: 'invalid_transition',
    });
    expect((await lineBySeq(orderId, 2)).status).toBe('planned');
  });

  it('replays the same key once', async () => {
    const orderId = await confirmedOrderId();
    await deliveryLine(orderId);
    const doc = await seedDocument(scopeA, 'clean');
    const body = plain(orderId, doc);
    expect((await markFromDelivery(body)).replayed).toBe(false);
    expect((await markFromDelivery(body)).replayed).toBe(true);
    expect(await auditRows(orderId)).toHaveLength(1);
  });
});
