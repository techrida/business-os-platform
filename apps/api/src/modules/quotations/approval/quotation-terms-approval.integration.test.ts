// C09 (US-126) integration tests on a real Postgres: non-standard terms (ticked, or detected from the customer's agreed
// payment term) route a quotation to Management with the rule's reason; the note is required; an open request keeps
// its old route; the terms facts are frozen after submit (0860) and carried by a revision. Setup copied from
// quotation-approval.integration.test.ts, with the 0861 `v_new` route published.
// Run: pnpm --filter @bos/api exec vitest run src/modules/quotations/approval/quotation-terms-approval.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  QuotationApprovalSnapshotSchema,
  type ApprovalRequestDto,
  type CreateQuotationBody,
  type Permission,
  type QuotationVersionDto,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { approvalRequests, approvalSteps, createStaffUser, quotationVersions, users } from '@bos/db';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Queue } from 'bullmq';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { buildLink, renderEmail } from '../../../platform/notify/templates';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import type { ApprovalEmailTemplate } from '../../approvals/ports';
import { ApprovalsService } from '../../approvals/requests.service';
import { DraftingService } from '../drafting/drafting.service';
import { ReviseService } from '../drafting/revise.service';
import {
  GOLDEN_ISSUE_DATE,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../drafting/quotation.fixture';
import { PricingService } from '../pricing/pricing.service';
import { QuotationSubmitService, QuotationSubmitStore } from './quotation-submit.service';
import {
  QUOTATION_VERSION_DOCUMENT_TYPE,
  QuotationVersionSubject,
} from './quotation-version.subject';
import { QuotationRenderNudge } from '../render/quotation-render.nudge';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const WORKSPACE_URL = 'http://workspace.test';
const now = new Date('2026-11-09T04:00:00Z');

// v1 of the quotation route as the seed published it before C09 (0861 `v_old`).
const V1_SPEC = {
  documentType: 'quotation_version',
  steps: [
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'Base route: accountant checks the quotation',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Base route: finance approves' },
  ],
  rules: [
    {
      id: 'management',
      when: {
        any: [
          { field: 'amountNpr', op: 'gt', value: '100000' },
          { field: 'discountApprovalRequired', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval: above 1,00,000 NPR or a discount above 12% ({effectiveDiscountPct}%)',
      },
      position: 'end',
      reason: 'Amount over NPR 1,00,000 or discount above 12%',
    },
    {
      id: 'over-10-lakh',
      when: { field: 'amountNpr', op: 'gt', value: '1000000' },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: 'Founder approval because the NPR amount exceeds 10,00,000',
      },
      position: 'end',
      reason: 'Amount over NPR 10,00,000',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

// Copied word for word from tools/seed-zitadel/src/db-seed.ts (QUOTATION_VERSION_WORKFLOW_SPEC, 0861 `v_new`).
// apps/api does not depend on the seed package, so it is not imported; keep the two in step.
const V_NEW_SPEC = {
  ...V1_SPEC,
  rules: [
    {
      ...V1_SPEC.rules[0]!,
      when: {
        any: [
          { field: 'amountNpr', op: 'gt', value: '100000' },
          { field: 'discountApprovalRequired', op: 'eq', value: true },
          { field: 'nonStandardTerms', op: 'eq', value: true },
        ],
      },
      add: {
        ...V1_SPEC.rules[0]!.add,
        reason:
          'Management approval: above 1,00,000 NPR, a discount above 12% ({effectiveDiscountPct}%) or non-standard terms',
      },
      reason: 'Amount over NPR 1,00,000, discount above 12% or terms are non-standard',
    },
    V1_SPEC.rules[1]!,
  ],
};
const MANAGEMENT_REASON = 'Amount over NPR 1,00,000, discount above 12% or terms are non-standard';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
/** The render queue the approval's nudge enqueues on (render on commit, S3). */
const renderQueue = { add: vi.fn((..._args: unknown[]) => Promise.resolve({})) };
let scopeB: TxScope;
let approvals: ApprovalsService;
let drafting: DraftingService;
let submitter: QuotationSubmitService;
let publishNext: (spec: unknown) => Promise<void>;
let reviser: ReviseService;

/** Real staff users of entity A, one per approver role, plus the admin who publishes the workflow. */
const U = { acc: '', fin: '', mgmt: '', founder: '', admin: '' };
/** The fake directory's role members (the engine still checks each one is active in the entity). */
const roles: Partial<Record<RoleKey, string[]>> = {};
const resetRoles = () => {
  roles.accountant = [U.acc];
  roles.finance = [U.fin];
  roles.management = [U.mgmt];
  roles.founder = [U.founder];
};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
/** Who calls: by default the fixture's owner, a sales user of entity A. */
const current: { userId: string; role: RoleKey; scope: TxScope | null } = {
  userId: '',
  role: 'sales',
  scope: null,
};
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
const scopeNow = (): TxScope => current.scope ?? scopeA;

const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...scopeNow(),
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  // act() checks the token's roles hold the step's role, so the principal carries the role too.
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: grantsOf(current.role),
});
/** One caller for every service, so switching the user or the entity switches it everywhere. */
const caller = {
  current: () => ({
    scope: scopeNow(),
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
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
/** NPR needs no rate; a call here means pricing took the FX path by mistake. */
const money = {
  toNprSnapshot: () => Promise.reject(new Error('MoneyService is not used for NPR quotations')),
} as unknown as MoneyService;

// The fakes run the REAL link and template validation, as NotifyService does at enqueue time: a decided notice
// linking outside the areas approval.decided allows fails here.
type Notice = {
  link: string;
  email?: { template: ApprovalEmailTemplate; vars: Record<string, string> };
};
const validate = (n: Notice) => {
  buildLink(WORKSPACE_URL, n.link);
  if (n.email !== undefined) {
    renderEmail(n.email.template, n.email.vars, { workspaceUrl: WORKSPACE_URL });
  }
  return Promise.resolve(undefined);
};
const notify = {
  notifyUser: vi.fn((_tx: unknown, n: Notice) => validate(n)),
  notifyRole: vi.fn((_tx: unknown, _role: unknown, n: Notice) => validate(n)),
};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve(null)),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  const admin0 = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await admin0.end();
  const bosAdmin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
  await bosAdmin.end();

  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  const [owner] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .select({ idpOrgId: users.idpOrgId })
      .from(users)
      .where(and(eq(users.tenantId, f.tenantId), eq(users.id, f.ownerUserId))),
  );
  const staff = async (roleKey: RoleKey) =>
    (
      await createStaffUser(appPool, {
        ...scopeA,
        idpOrgId: owner!.idpOrgId,
        roleKeys: [roleKey],
      })
    ).userId;
  U.acc = await staff('accountant');
  U.fin = await staff('finance');
  U.mgmt = await staff('management');
  U.founder = await staff('founder');
  U.admin = await staff('founder');
  resetRoles();

  const audit = new AuditService(db);
  // The seed's workflow, published in entity A as an admin would.
  as(U.admin, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  const adminPublisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => now);
  await admin.createWorkflow({ key: 'quotation_version', name: 'Quotation', spec: V_NEW_SPEC });
  await adminPublisher.publish('quotation_version', 1, SKIP_LIVE_PUBLISHER_CHECK);
  publishNext = async (spec: unknown) => {
    as(U.admin, 'founder');
    try {
      const added = await admin.addVersion('quotation_version', spec);
      await adminPublisher.publish('quotation_version', added.version, SKIP_LIVE_PUBLISHER_CHECK);
    } finally {
      as(f.ownerUserId, 'sales');
    }
  };

  approvals = new ApprovalsService(db, audit, notify, directory, caller, () => now);
  approvals.registerSubject(
    new QuotationVersionSubject(
      () => now,
      new QuotationRenderNudge(renderQueue as unknown as Queue),
    ),
  );
  const pricing = new PricingService(money);
  drafting = new DraftingService(
    db,
    new NumberingService(),
    pricing,
    authz as unknown as AuthzService,
    audit,
    caller,
    new CurrencyEnabledService(new SettingsService(db)),
  );
  reviser = new ReviseService(
    db,
    pricing,
    new SettingsService(db),
    approvals,
    authz as unknown as AuthzService,
    audit,
    caller,
    () => now,
  );
  submitter = new QuotationSubmitService(
    db,
    authz as unknown as AuthzService,
    pricing,
    approvals,
    notify,
    audit,
    new QuotationSubmitStore(),
    caller,
    new SettingsService(db),
    () => now,
  );
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRoles();
  current.scope = null;
  as(f.ownerUserId, 'sales');
});

// ---------------------------------------------------------------------------------------- helpers

/** The HttpException `promise` rejects with; fails the test when it resolves. */
async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** The pg error behind `error` (drizzle may wrap it as `cause`). */
function pgErrorOf(error: unknown): { code?: string; constraint?: string } {
  let e: unknown = error;
  for (let depth = 0; typeof e === 'object' && e !== null && depth < 3; depth++) {
    const { code, constraint, cause } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string' && code.length === 5) {
      return { code, ...(typeof constraint === 'string' ? { constraint } : {}) };
    }
    e = cause;
  }
  return {};
}

/** Reads (and the tamper write) in entity A as the system, under RLS like the services. */
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

/** A draft of entity A owned by the fixture's owner: one VAT 13% line at `unitPrice`, NPR. */
async function draft(
  unitPrice: string,
  extra: Partial<CreateQuotationBody> = {},
): Promise<{ quotationId: string; versionId: string; rowVersion: number }> {
  const body: CreateQuotationBody = {
    supplyType: 'service',
    opportunityId: f.opportunityId,
    currency: 'NPR',
    issueDate: GOLDEN_ISSUE_DATE,
    validUntil: '2026-12-09',
    lines: [
      {
        description: 'Implementation',
        uom: 'job',
        quantity: '1',
        unitPrice,
        taxCodeId: f.taxCodeVat13Id,
      },
    ],
    ...extra,
  };
  const created = await drafting.create(body, randomUUID());
  const version = await drafting.getVersion(created.id, created.currentVersionId);
  return {
    quotationId: created.id,
    versionId: created.currentVersionId,
    rowVersion: version.version,
  };
}

const submit = (
  d: { quotationId: string; versionId: string },
  expectedVersion: number,
  key: string = randomUUID(),
): Promise<QuotationVersionDto> =>
  submitter.submit(d.quotationId, d.versionId, { expectedVersion }, key);

const versionRow = async (versionId: string) => {
  const [row] = await read((tx) =>
    tx.select().from(quotationVersions).where(eq(quotationVersions.id, versionId)),
  );
  return row!;
};

const requestsOf = (versionId: string) =>
  read((tx) =>
    tx
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.documentType, QUOTATION_VERSION_DOCUMENT_TYPE),
          eq(approvalRequests.documentId, versionId),
        ),
      ),
  );

const requestVersionOf = async (requestId: string) => {
  const [row] = await read((tx) =>
    tx
      .select({ version: approvalRequests.version })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, requestId)),
  );
  return row!.version;
};

/** `user` (holding `role`) acts on the request's active step at its current version. */
async function act(
  user: string,
  role: RoleKey,
  requestId: string,
  action: 'approve' | 'return' | 'reject',
): Promise<ApprovalRequestDto> {
  const expectedVersion = await requestVersionOf(requestId);
  as(user, role);
  try {
    return await approvals.act(
      requestId,
      {
        action,
        expectedVersion,
        ...(action === 'approve' ? {} : { comment: `${action} for the test` }),
      },
      randomUUID(),
    );
  } finally {
    as(f.ownerUserId, 'sales');
  }
}

// ------------------------------------------------------------------------------------------------ C09 helpers

const NOTE = 'Payment 60 days after delivery';

/** The id of a payment term of the tenant with `code` (created when missing). */
async function paymentTerm(code: string, netDays: number): Promise<string> {
  return read(async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.payment_terms (tenant_id, code, name, net_days)
          VALUES (${f.tenantId}, ${code}, ${`Net ${netDays}`}, ${netDays})
          ON CONFLICT (tenant_id, code) DO NOTHING`,
    );
    const { rows } = await tx.execute<{ id: string }>(
      sql`SELECT id FROM app.payment_terms WHERE tenant_id = ${f.tenantId} AND code = ${code}`,
    );
    return rows[0]!.id;
  });
}

/** Gives the customer `termId` as its agreed payment term in entity A (null: no account row). */
async function setCustomerTerm(termId: string | null): Promise<void> {
  await read(async (tx) => {
    await tx.execute(
      sql`DELETE FROM app.party_accounts
          WHERE tenant_id = ${f.tenantId} AND organization_id = ${f.entityId} AND party_id = ${f.customerPartyId}`,
    );
    if (termId === null) return;
    await tx.execute(
      sql`INSERT INTO app.party_accounts (tenant_id, organization_id, party_id, default_currency, payment_term_id)
          VALUES (${f.tenantId}, ${f.entityId}, ${f.customerPartyId}, 'NPR', ${termId})`,
    );
  });
}

const ticked = { nonStandardTerms: true, nonStandardTermsNote: NOTE };

/** The request of a submitted version with its step roles and the management step's reason. */
async function routeOf(versionId: string) {
  const [request] = await requestsOf(versionId);
  const steps = await read((tx) =>
    tx
      .select({ roleKey: approvalSteps.roleKey, reason: approvalSteps.reason })
      .from(approvalSteps)
      .where(eq(approvalSteps.requestId, request!.id))
      .orderBy(asc(approvalSteps.seq)),
  );
  return { request: request!, steps };
}

// ------------------------------------------------------------------------------------------------ tests

beforeEach(async () => {
  await setCustomerTerm(null);
});

describe('submit routes', () => {
  it('I1 ticked terms on NPR 50,000 add Management with the reason', async () => {
    const d = await draft('50000.00', ticked);
    await submit(d, d.rowVersion);
    const { request, steps } = await routeOf(d.versionId);
    expect(steps.map((s) => s.roleKey)).toEqual(['accountant', 'finance', 'management']);
    expect(steps[2]!.reason).toBe(MANAGEMENT_REASON);
    const snapshot = QuotationApprovalSnapshotSchema.parse(request.snapshot);
    expect(snapshot).toMatchObject({ nonStandardTerms: true, nonStandardTermsNote: NOTE });
  });

  it("I3 a payment term other than the customer's routes to Management", async () => {
    const agreed = await paymentTerm('NET30', 30);
    const other = await paymentTerm('NET60', 60);
    await setCustomerTerm(agreed);
    const d = await draft('50000.00', { paymentTermId: other });
    const dto = await drafting.getVersion(d.quotationId, d.versionId);
    expect(dto.nonStandardTerms).toBe(false);
    expect(dto.termsDeviation).toMatchObject({
      paymentTermDiffers: true,
      customerPaymentTermId: agreed,
    });
    await submit(d, d.rowVersion);
    expect((await routeOf(d.versionId)).steps.map((s) => s.roleKey)).toEqual([
      'accountant',
      'finance',
      'management',
    ]);
  });

  it('I4 saving again keeps detectedAt and the content hash input', async () => {
    await setCustomerTerm(await paymentTerm('NET30', 30));
    const d = await draft('50000.00', { paymentTermId: await paymentTerm('NET60', 60) });
    const first = (await drafting.getVersion(d.quotationId, d.versionId)).termsDeviation;
    const saved = await drafting.updateDraft(d.quotationId, d.versionId, {
      expectedVersion: d.rowVersion,
    });
    await drafting.updateDraft(d.quotationId, d.versionId, { expectedVersion: saved.version });
    const again = (await drafting.getVersion(d.quotationId, d.versionId)).termsDeviation;
    expect(first).not.toBeNull();
    expect(again).toEqual(first);
  });
});

describe('note required', () => {
  it('I2 a ticked box without a note is refused, nothing written', async () => {
    const before = await read((tx) =>
      tx.select({ n: sql<number>`count(*)::int` }).from(quotationVersions),
    );
    const refused = await httpErrorOf(draft('50000.00', { nonStandardTerms: true }));
    expect(refused.getStatus()).toBe(400);
    expect(refused.getResponse()).toMatchObject({ code: 'non_standard_terms_note_required' });
    const after = await read((tx) =>
      tx.select({ n: sql<number>`count(*)::int` }).from(quotationVersions),
    );
    expect(after).toEqual(before);

    const d = await draft('50000.00');
    const update = await httpErrorOf(
      drafting.updateDraft(d.quotationId, d.versionId, {
        expectedVersion: d.rowVersion,
        nonStandardTerms: true,
        nonStandardTermsNote: null,
      }),
    );
    expect(update.getStatus()).toBe(400);
    expect(update.getResponse()).toMatchObject({ code: 'non_standard_terms_note_required' });
    const row = await versionRow(d.versionId);
    expect(row.version).toBe(d.rowVersion);
    expect(row.nonStandardTerms).toBe(false);
  });
});

describe('open requests', () => {
  it('I5 an open request keeps its old route', async () => {
    await publishNext(V1_SPEC);
    const old = await draft('50000.00', ticked);
    await submit(old, old.rowVersion);
    const oldRoute = await routeOf(old.versionId);
    expect(oldRoute.steps.map((s) => s.roleKey)).toEqual(['accountant', 'finance']);

    await publishNext(V_NEW_SPEC);
    expect((await routeOf(old.versionId)).steps.map((s) => s.roleKey)).toEqual([
      'accountant',
      'finance',
    ]);
    await act(U.acc, 'accountant', oldRoute.request.id, 'approve');
    const done = await act(U.fin, 'finance', oldRoute.request.id, 'approve');
    expect(done.status).toBe('approved');

    const fresh = await draft('50000.00', ticked);
    await submit(fresh, fresh.rowVersion);
    expect((await routeOf(fresh.versionId)).steps.map((s) => s.roleKey)).toEqual([
      'accountant',
      'finance',
      'management',
    ]);
  });
});

describe('freeze', () => {
  it('I7 terms facts are frozen after submit', async () => {
    const d = await draft('50000.00', ticked);
    await submit(d, d.rowVersion);
    const error = await ownerPool
      .query('UPDATE app.quotation_versions SET non_standard_terms = false WHERE id = $1', [
        d.versionId,
      ])
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(pgErrorOf(error)).toEqual({
      code: '23514',
      constraint: 'quotation_versions_terms_facts_frozen_check',
    });
  });
});

describe('revise', () => {
  it('I6 a revision keeps the tick and note and writes calc_version 2', async () => {
    const d = await draft('50000.00', ticked);
    await submit(d, d.rowVersion);
    const { request } = await routeOf(d.versionId);
    await act(U.acc, 'accountant', request.id, 'approve');
    await act(U.fin, 'finance', request.id, 'approve');
    await act(U.mgmt, 'management', request.id, 'approve');

    const revision = await reviser.revise(
      d.quotationId,
      {
        reason: 'Customer asked for a lower price',
        expectedVersion: (await versionRow(d.versionId)).version,
      },
      randomUUID(),
    );
    expect(revision).toMatchObject({ nonStandardTerms: true, nonStandardTermsNote: NOTE });
    expect((await versionRow(revision.id)).calcVersion).toBe(2);
  });
});
