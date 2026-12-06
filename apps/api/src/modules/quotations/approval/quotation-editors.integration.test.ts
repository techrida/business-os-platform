// Integration tests of US-129 (unit C10) on a real Postgres (Testcontainers, needs Docker): anyone whose save changed
// the content of a draft version is barred from every approval step of it, and R-66's sole-Founder exception. The
// harness is quotation-approval.integration.test.ts's (real DraftingService, QuotationSubmitService,
// ApprovalsService with the seed's quotation workflow, AuditService; faked notify, directory, caller and authz.assert
// on the real can()), plus the real QuotationPreviewService for the route preview. The third person is U.founder
// editing with founder grants: no other role holds quotation.draft beyond `own`.
// Run: pnpm --filter @bos/api exec vitest run src/modules/quotations/approval/quotation-editors.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type ApprovalRequestDto,
  type CreateQuotationBody,
  type Discount,
  type Permission,
  type QuotationVersionDto,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  approvalSteps,
  createStaffUser,
  quotationVersions,
  quotations,
  users,
} from '@bos/db';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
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
import { QuotationPreviewService } from '../preview/quotation-preview.service';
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

// Copied word for word from tools/seed-zitadel/src/db-seed.ts (QUOTATION_VERSION_WORKFLOW_SPEC, v1 of the
// quotation route). apps/api does not depend on the seed package, so it is not imported; keep the two in step.
const QUOTATION_VERSION_WORKFLOW_SPEC: unknown = {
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

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
/** The render queue the approval's nudge enqueues on (render on commit, S3). */
const renderQueue = { add: vi.fn((..._args: unknown[]) => Promise.resolve({})) };
let approvals: ApprovalsService;
let drafting: DraftingService;
let submitter: QuotationSubmitService;
let previews: QuotationPreviewService;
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
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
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
  await admin.createWorkflow({
    key: 'quotation_version',
    name: 'Quotation',
    spec: QUOTATION_VERSION_WORKFLOW_SPEC,
  });
  await adminPublisher.publish('quotation_version', 1, SKIP_LIVE_PUBLISHER_CHECK);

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
  previews = new QuotationPreviewService(
    db,
    authz as unknown as AuthzService,
    pricing,
    approvals,
    caller,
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

/** Reads (and the tamper write) in entity A as the system, under RLS like the services. */
const read = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scopeA, systemActor('test'), fn);

/** A draft of entity A owned by the fixture's owner: one VAT 13% line at `unitPrice`, NPR. */
async function draft(
  unitPrice: string,
  discount?: Discount,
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
    ...(discount === undefined ? {} : { discount }),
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

const stepRolesOf = async (requestId: string) =>
  (
    await read((tx) =>
      tx
        .select({ roleKey: approvalSteps.roleKey })
        .from(approvalSteps)
        .where(eq(approvalSteps.requestId, requestId))
        .orderBy(asc(approvalSteps.seq)),
    )
  ).map((s) => s.roleKey);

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

// ------------------------------------------------------------------------------------------------ tests

/** The line E1, E4, E5 and E6 save: the draft's one line at a new price. */
const repricedLines = () => [
  {
    description: 'Implementation',
    uom: 'job',
    quantity: '1',
    unitPrice: '60000.00',
    taxCodeId: f.taxCodeVat13Id,
  },
];

/** U.founder (founder grants) saves the draft at 60,000; the caller is the owner again afterwards. */
async function founderReprices(d: { quotationId: string; versionId: string; rowVersion: number }) {
  as(U.founder, 'founder');
  try {
    await drafting.updateDraft(d.quotationId, d.versionId, {
      expectedVersion: d.rowVersion,
      lines: repricedLines(),
    });
  } finally {
    as(f.ownerUserId, 'sales');
  }
}

const editorsOf = async (versionId: string) =>
  (
    await ownerPool.query<{ user_id: string; edit_count: number }>(
      'SELECT user_id, edit_count FROM app.record_editors WHERE subject_id = $1',
      [versionId],
    )
  ).rows;

/** Runs `fn` with every user of the tenant but U.founder inactive, then makes them active again. */
async function withFounderAlone<T>(fn: () => Promise<T>): Promise<T> {
  const others = await read((tx) =>
    tx
      .update(users)
      .set({ status: 'inactive' })
      .where(and(eq(users.tenantId, f.tenantId), ne(users.id, U.founder)))
      .returning({ id: users.id }),
  );
  try {
    return await fn();
  } finally {
    await read((tx) =>
      tx
        .update(users)
        .set({ status: 'active' })
        .where(
          and(
            eq(users.tenantId, f.tenantId),
            inArray(
              users.id,
              others.map((o) => o.id),
            ),
          ),
        ),
    );
  }
}

/** The Founder drafts in entity A (while everyone is active) and is the step's only accountant. */
async function founderDraft() {
  roles.accountant = [U.founder];
  as(U.founder, 'founder');
  return draft('50000.00');
}

/** The Founder submits `d`, called inside withFounderAlone; the open request, with the Founder exempted. */
async function submitAlone(d: { quotationId: string; versionId: string }) {
  as(U.founder, 'founder');
  await submit(d, (await versionRow(d.versionId)).version);
  const [request] = await requestsOf(d.versionId);
  expect(request!.sodExemptedUserIds).toEqual([U.founder]);
  return request!;
}

describe('quotation approval: editors of a draft cannot approve it (US-129)', () => {
  it('E1 someone whose save changed the price cannot approve the version', async () => {
    roles.accountant = [U.founder, U.acc];
    const d = await draft('50000.00');
    await founderReprices(d);
    await submit(d, (await versionRow(d.versionId)).version);
    const [request] = await requestsOf(d.versionId);

    const error = await httpErrorOf(act(U.founder, 'accountant', request!.id, 'approve'));
    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toMatchObject({ reason: 'separation_of_duties' });
    await act(U.acc, 'accountant', request!.id, 'approve');
  });

  it('E2 the editor is absent from the stored eligible names of every step', async () => {
    roles.accountant = [U.founder, U.acc];
    const d = await draft('50000.00');
    await founderReprices(d);
    await submit(d, (await versionRow(d.versionId)).version);
    const [request] = await requestsOf(d.versionId);

    as(U.founder, 'founder');
    const dto = await approvals.get(request!.id);
    const eligible = dto.eligibleSnapshot!.steps[0]!.eligible.map((e) => e.userId);
    expect(eligible).toContain(U.acc);
    expect(eligible).not.toContain(U.founder);
    expect(request!.sodUserIds).toEqual(expect.arrayContaining([f.ownerUserId, U.founder]));
    expect(request!.sodExemptedUserIds).toEqual([]);
  });

  it('E3 a save that changes nothing material records nobody', async () => {
    roles.accountant = [U.founder];
    const d = await draft('50000.00');
    as(U.founder, 'founder');
    await drafting.updateDraft(d.quotationId, d.versionId, { expectedVersion: d.rowVersion });
    as(f.ownerUserId, 'sales');

    await submit(d, (await versionRow(d.versionId)).version);
    const requests = await requestsOf(d.versionId);
    expect(requests).toHaveLength(1);
    as(U.founder, 'founder');
    const dto = await approvals.get(requests[0]!.id);
    expect(dto.eligibleSnapshot!.steps[0]!.eligible.map((e) => e.userId)).toEqual([U.founder]);
    expect((await editorsOf(d.versionId)).map((r) => r.user_id)).toEqual([f.ownerUserId]);
  });

  it('E4 when every approver of a step edited the draft, submit is refused', async () => {
    roles.accountant = [U.founder];
    const d = await draft('50000.00');
    await founderReprices(d);

    const error = await httpErrorOf(submit(d, (await versionRow(d.versionId)).version));
    expect(error.getStatus()).toBe(422);
    expect(error.getResponse()).toMatchObject({ code: 'NO_ELIGIBLE_APPROVER' });
    expect(await requestsOf(d.versionId)).toEqual([]);
    expect((await versionRow(d.versionId)).status).toBe('draft');
  });

  it('E5 the route preview shows the same block before submit', async () => {
    roles.accountant = [U.founder];
    const d = await draft('50000.00');
    await founderReprices(d);

    const result = await previews.preview(d.quotationId, d.versionId, {
      currency: 'NPR',
      lines: repricedLines(),
    });
    expect(result.route.blocked).toBe(true);
  });

  it("E6 the owner's own saves and the creator note change nothing for others", async () => {
    const d = await draft('50000.00');
    await drafting.updateDraft(d.quotationId, d.versionId, {
      expectedVersion: d.rowVersion,
      lines: repricedLines(),
    });

    await submit(d, (await versionRow(d.versionId)).version);
    const [request] = await requestsOf(d.versionId);
    expect(await stepRolesOf(request!.id)).toEqual(['accountant', 'finance']);
    expect(await editorsOf(d.versionId)).toEqual([{ user_id: f.ownerUserId, edit_count: 2 }]);
  });

  it("E8 a revision's first editor is its reviser; the old version's editors are not carried over", async () => {
    const d = await draft('50000.00');
    await founderReprices(d);
    await submit(d, (await versionRow(d.versionId)).version);
    const [request] = await requestsOf(d.versionId);
    await act(U.acc, 'accountant', request!.id, 'reject');

    const revision = await reviser.revise(
      d.quotationId,
      {
        reason: 'Customer asked for a lower price',
        expectedVersion: (await versionRow(d.versionId)).version,
      },
      randomUUID(),
    );
    expect((await editorsOf(d.versionId)).map((r) => r.user_id).sort()).toEqual(
      [f.ownerUserId, U.founder].sort(),
    );
    expect(await editorsOf(revision.id)).toEqual([{ user_id: f.ownerUserId, edit_count: 1 }]);
  });

  // Last in the file: it deactivates every other user of the tenant for its duration.
  it('E7 the sole Founder of an entity may approve a quotation made there', async () => {
    roles.accountant = [U.founder];
    as(U.founder, 'founder');
    const d = await draft('50000.00');
    const others = await read((tx) =>
      tx
        .update(users)
        .set({ status: 'inactive' })
        .where(and(eq(users.tenantId, f.tenantId), ne(users.id, U.founder)))
        .returning({ id: users.id }),
    );
    try {
      as(U.founder, 'founder');
      await submit(d, (await versionRow(d.versionId)).version);
      const [request] = await requestsOf(d.versionId);
      // The Founder created the draft, so they are its owner, submitter and only editor; R-66 takes them off.
      const [quotation] = await read((tx) =>
        tx
          .select({ ownerUserId: quotations.ownerUserId })
          .from(quotations)
          .where(eq(quotations.id, d.quotationId)),
      );
      expect(quotation!.ownerUserId).toBe(U.founder);
      expect(request!.sodUserIds).toEqual([]);
      expect(request!.sodExemptedUserIds).toEqual([U.founder]);
      await act(U.founder, 'accountant', request!.id, 'approve');
    } finally {
      await read((tx) =>
        tx
          .update(users)
          .set({ status: 'active' })
          .where(
            and(
              eq(users.tenantId, f.tenantId),
              inArray(
                users.id,
                others.map((o) => o.id),
              ),
            ),
          ),
      );
    }
  });

  it('E9 the exempted Founder is refused once a member is active again while the request waits (R-91)', async () => {
    const d = await founderDraft();
    const request = await withFounderAlone(() => submitAlone(d));
    // withFounderAlone has made everyone active again: the Founder is no longer alone.
    const error = await httpErrorOf(act(U.founder, 'accountant', request.id, 'approve'));
    expect(error.getStatus()).toBe(403);
    expect(error.getResponse()).toMatchObject({ reason: 'separation_of_duties' });
    expect((await versionRow(d.versionId)).status).toBe('submitted');
  });

  it('E10 the exempted Founder is refused once a new member joins while the request waits (R-91)', async () => {
    const d = await founderDraft();
    await withFounderAlone(async () => {
      const request = await submitAlone(d);
      const [founder] = await read((tx) =>
        tx
          .select({ idpOrgId: users.idpOrgId })
          .from(users)
          .where(and(eq(users.tenantId, f.tenantId), eq(users.id, U.founder))),
      );
      await createStaffUser(appPool, {
        ...scopeA,
        idpOrgId: founder!.idpOrgId,
        roleKeys: ['sales'],
      });
      const error = await httpErrorOf(act(U.founder, 'accountant', request.id, 'approve'));
      expect(error.getStatus()).toBe(403);
      expect(error.getResponse()).toMatchObject({ reason: 'separation_of_duties' });
    });
    expect((await versionRow(d.versionId)).status).toBe('submitted');
  });
});
