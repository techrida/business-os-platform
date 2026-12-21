// Shared setup for the timesheets integration tests (Testcontainers Postgres, needs Docker in WSL).
// Real: migrations as bos_owner, queries as bos_app (so the 0224/0227 CHECKs and timesheet_entries_guard run), the
// real ApprovalsService with the timesheet_entry workflow published through ApprovalsAdminService (the spec is
// TIMESHEET_ENTRY_WORKFLOW_SPEC, which 0227 seeds word for word), the real TimesheetEntrySubject, AuditService and
// RoleCache. Faked: notify (it still validates links and templates), the role directory (role -> users; the users are
// real staff of the entity), and the request context. Principals carry their role's default grants only: no test
// grants approvals.requests.act to a head, a Project Manager or an Operations Head, so the route the engine gives
// them is the production route.
// Not a test file itself: vitest only runs *.test.ts.
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type AccessScope,
  type ApprovalRequestDto,
  type Permission,
  type RoleKey,
  type TimesheetEntryInput,
  type WorkflowSpec,
} from '@bos/contracts';
import {
  approvalRequests,
  approvalSteps,
  createDepartment,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  timesheetEntries,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { buildLink, renderEmail } from '../../../platform/notify/templates';
import {
  TIMESHEET_ENTRY_DOCUMENT_TYPE,
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
} from '../../access-settings/access-catalogue';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import type { ApprovalEmailTemplate } from '../../approvals/ports';
import { ApprovalsService } from '../../approvals/requests.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { CostRatesService } from '../cost-rates.service';
import { TimesheetEntriesService } from '../timesheet-entries.service';
import { TimesheetEntrySubject } from '../timesheet-entry.subject';
import type { TimesheetsCaller } from '../timesheets.caller';

export const NOW = new Date('2026-11-09T04:00:00Z');
const WORKSPACE_URL = 'http://workspace.test';

/** A pool on the test database as bos_app, its drizzle handle and its close: a *.test.ts may import pg, this helper may not (eslint.config.mjs, D32). */
export type Connect = (appUrl: string) => { pool: FixturePool; db: Db; end: () => Promise<void> };
type FixturePool = Parameters<typeof createParty>[0];

export interface Harness {
  testDb: TestDatabase;
  appPool: FixturePool;
  db: Db;
  scope: TxScope;
  approvals: ApprovalsService;
  rates: CostRatesService;
  entries: TimesheetEntriesService;
  /** The caller the services read; `as` switches it. For a test that builds the module itself. */
  caller: TimesheetsCaller;
  /** Staff users of the entity, by the part they play. */
  U: Record<
    | 'emp'
    | 'emp2'
    | 'head'
    | 'pm'
    | 'ops'
    | 'mgmt'
    | 'fin'
    | 'admin'
    | 'empB'
    | 'headPm'
    | 'mgrSelf',
    string
  >;
  dept: { eng: string; b: string; headless: string };
  /** The fake directory's role members; tests may change them (reset in `resetRoles`). */
  roles: Partial<Record<RoleKey, string[]>>;
  resetRoles: () => void;
  /**
   * Act as `userId` holding `role` with that role's default grants, changed by `grants`: a scope sets the grant, null
   * removes it.
   */
  as: (userId: string, role: RoleKey, grants?: GrantOverrides) => void;
  /** A new staff user of the entity holding `role`, in `departmentId` when given. */
  newStaff: (role: RoleKey, departmentId?: string) => Promise<string>;
  done: () => Promise<void>;
}

export type GrantOverrides = Partial<Record<Permission, AccessScope | null>>;

const grantsOf = (role: RoleKey, overrides: GrantOverrides = {}) => {
  const grants = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<
    Permission,
    AccessScope
  >;
  for (const [permission, scope] of Object.entries(overrides) as [
    Permission,
    AccessScope | null,
  ][]) {
    if (scope === null) grants.delete(permission);
    else grants.set(permission, scope);
  }
  return grants;
};

export async function setUp(connect: Connect): Promise<Harness> {
  const testDb = await createTestDatabase();
  // The no-RLS test role: the tests read and seed outside a request, where row-level security shows no row (X-T06).
  const { pool: appPool, db, end } = connect(testDb.appNoRlsUrl);
  const tenant = await createTenantWithEntity(appPool);
  const scope: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };

  const current: { userId: string; role: RoleKey; grants: GrantOverrides } = {
    userId: '',
    role: 'operations_officer',
    grants: {},
  };
  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [current.role],
    departmentId: null,
    level: 'staff',
    status: 'active',
    grants: grantsOf(current.role, current.grants),
  });
  const caller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
      principal: principalNow(),
    }),
  };
  const as = (userId: string, role: RoleKey, grants: GrantOverrides = {}) => {
    current.userId = userId;
    current.role = role;
    current.grants = grants;
  };

  const dept = {
    eng: (await createDepartment(appPool, scope)).departmentId,
    b: (await createDepartment(appPool, scope)).departmentId,
    headless: (await createDepartment(appPool, scope)).departmentId,
  };
  const staff = async (role: RoleKey, departmentId?: string) =>
    (
      await createStaffUser(appPool, {
        ...scope,
        idpOrgId: tenant.idpOrgId,
        roleKeys: [role],
        ...(departmentId === undefined ? {} : { departmentId }),
      })
    ).userId;
  const U: Harness['U'] = {
    emp: await staff('operations_officer', dept.eng),
    emp2: await staff('operations_officer', dept.eng),
    head: await staff('operations_officer', dept.eng),
    pm: await staff('pmo', dept.eng),
    ops: await staff('operations_head'),
    mgmt: await staff('management'),
    fin: await staff('finance'),
    admin: await staff('founder'),
    empB: await staff('operations_officer', dept.b),
    headPm: await staff('pmo', dept.b),
    mgrSelf: await staff('management', dept.headless),
  };
  for (const [d, head] of [
    [dept.eng, U.head],
    [dept.b, U.headPm],
  ] as const) {
    await withTx(db, scope, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.departments SET head_user_id = ${head} WHERE id = ${d}`),
    );
  }

  const roles: Partial<Record<RoleKey, string[]>> = {};
  const resetRoles = () => {
    roles.operations_head = [U.ops];
    roles.management = [U.mgmt];
    roles.founder = [U.admin];
  };
  resetRoles();

  type Notice = {
    link: string;
    email?: { template: ApprovalEmailTemplate; vars: Record<string, string> };
  };
  const validate = (n: Notice) => {
    buildLink(WORKSPACE_URL, n.link);
    if (n.email !== undefined)
      renderEmail(n.email.template, n.email.vars, { workspaceUrl: WORKSPACE_URL });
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

  const audit = new AuditService(db);
  as(U.admin, 'founder');
  const admin = new ApprovalsAdminService(db, audit, caller, () => NOW);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => NOW);
  await admin.createWorkflow({
    key: TIMESHEET_ENTRY_DOCUMENT_TYPE,
    name: 'Timesheet entry',
    spec: TIMESHEET_ENTRY_WORKFLOW_SPEC,
  });
  await publisher.publish(TIMESHEET_ENTRY_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  const approvals = new ApprovalsService(
    db,
    audit,
    notify,
    directory,
    caller,
    () => NOW,
    new RoleCache(db),
  );
  approvals.registerSubject(new TimesheetEntrySubject());
  const rates = new CostRatesService(db, audit, caller, () => NOW);
  const entries = new TimesheetEntriesService(
    db,
    approvals,
    audit,
    caller,
    new ReportingLineService(),
    () => NOW,
  );

  return {
    testDb,
    appPool,
    db,
    scope,
    approvals,
    rates,
    entries,
    caller,
    U,
    dept,
    roles,
    resetRoles,
    as,
    newStaff: staff,
    done: async () => {
      await end();
      await testDb.drop();
    },
  };
}

// ---------------------------------------------------------------------------------------- fixtures

const sys = <T>(h: Harness, fn: (tx: DbTransaction) => Promise<T>): Promise<T> =>
  withTx(h.db, h.scope, systemActor('test'), fn);

/**
 * A manual project managed by `pm`, with `members` on its team, in `status`. `active` and `on_hold` go through
 * planned and an approved NPR 250,000 baseline budget, as projects_guard requires (D-P5-10).
 */
export async function newProject(
  h: Harness,
  opts: { pm: string; members: string[]; status: 'draft' | 'planned' | 'active' | 'on_hold' },
): Promise<string> {
  const { partyId } = await createParty(h.appPool, {
    tenantId: h.scope.tenantId,
    kind: 'customer',
  });
  const projectId = randomUUID();
  await sys(h, async (tx) => {
    await tx.execute(
      sql`UPDATE app.parties SET legal_name = 'Acme Pvt. Ltd.', address_line = 'Durbar Marg 1', address_city = 'Kathmandu' WHERE id = ${partyId} AND tenant_id = ${h.scope.tenantId}`,
    );
    await tx.execute(sql`INSERT INTO app.customers (id, tenant_id)
      VALUES (${partyId}, ${h.scope.tenantId})`);
    await tx.execute(sql`INSERT INTO app.projects
        (id, tenant_id, organization_id, code, name, origin, type, customer_party_id, project_manager_user_id, manual_reason)
      VALUES (${projectId}, ${h.scope.tenantId}, ${h.scope.organizationId}, ${`PRJ-${projectId.slice(0, 8)}`},
              'Website rebuild', 'manual', 'software', ${partyId}, ${opts.pm}, 'No handover yet')`);
    for (const userId of opts.members) {
      await tx.execute(sql`INSERT INTO app.project_team_members (tenant_id, organization_id, project_id, user_id, project_role)
        VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, ${projectId}, ${userId}, 'Engineer')`);
    }
  });
  if (opts.status === 'draft') return projectId;
  await sys(h, (tx) =>
    tx.execute(sql`UPDATE app.projects SET status = 'planned' WHERE id = ${projectId}`),
  );
  if (opts.status === 'planned') return projectId;
  await approvedBaseline(h, projectId);
  await sys(h, (tx) =>
    tx.execute(
      sql`UPDATE app.projects SET status = 'active', baseline_budget_approved_at = now() WHERE id = ${projectId}`,
    ),
  );
  if (opts.status === 'on_hold') {
    await sys(h, (tx) =>
      tx.execute(
        sql`UPDATE app.projects SET status = 'on_hold', hold_reason = 'Customer paused', held_at = now() WHERE id = ${projectId}`,
      ),
    );
  }
  return projectId;
}

/** An approved NPR 250,000 baseline, named by an approved project_budget request, as the engine would end it. */
async function approvedBaseline(h: Harness, projectId: string): Promise<void> {
  await sys(h, async (tx) => {
    const budget = await tx.execute<{ id: string }>(sql`INSERT INTO app.project_budgets
        (tenant_id, organization_id, project_id, kind, revision_no, currency, fx_rate, total_amount, total_npr_equiv)
      VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, ${projectId}, 'baseline', 0, 'NPR', 1, 250000.00, 250000.00)
      RETURNING id`);
    const budgetId = budget.rows[0]!.id;
    await tx.execute(sql`INSERT INTO app.project_budget_lines
        (tenant_id, organization_id, budget_id, line_no, category, description, amount, npr_equiv)
      VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, ${budgetId}, 1, 'labour', 'Engineering', 250000.00, 250000.00)`);
    let def = (
      await tx.execute<{ id: string; current_version_id: string }>(
        sql`SELECT id, current_version_id FROM app.workflow_definitions
             WHERE tenant_id = ${h.scope.tenantId} AND organization_id = ${h.scope.organizationId} AND key = 'project_budget'`,
      )
    ).rows[0];
    if (def === undefined) {
      const d = await tx.execute<{ id: string }>(sql`INSERT INTO app.workflow_definitions
          (tenant_id, organization_id, key, name, document_type)
        VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, 'project_budget', 'project_budget', 'project_budget') RETURNING id`);
      const v = await tx.execute<{ id: string }>(sql`INSERT INTO app.workflow_versions
          (tenant_id, organization_id, definition_id, version, status, spec, published_at)
        VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, ${d.rows[0]!.id}, 1, 'published',
                ${JSON.stringify({ documentType: 'project_budget', steps: [], rules: [] })}::jsonb, now()) RETURNING id`);
      await tx.execute(
        sql`UPDATE app.workflow_definitions SET current_version_id = ${v.rows[0]!.id} WHERE id = ${d.rows[0]!.id}`,
      );
      def = { id: d.rows[0]!.id, current_version_id: v.rows[0]!.id };
    }
    const request = await tx.execute<{ id: string }>(sql`INSERT INTO app.approval_requests
        (tenant_id, organization_id, definition_id, workflow_version_id, document_type, document_id, document_number,
         title, snapshot, snapshot_sha256, facts, requester_user_id, sod_user_ids, status, current_seq, decided_at)
      VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, ${def.id}, ${def.current_version_id}, 'project_budget',
              ${budgetId}, 'BUD-1', 'Budget', '{}'::jsonb, decode(repeat('00', 32), 'hex'), '{}'::jsonb, ${h.U.admin},
              ARRAY[]::uuid[], 'approved', 1, now())
      RETURNING id`);
    await tx.execute(sql`UPDATE app.project_budgets SET status = 'approved', submitted_at = now(), approved_at = now(),
        approval_request_id = ${request.rows[0]!.id}, version = version + 1 WHERE id = ${budgetId}`);
  });
}

/** A rate card row for `userId`, created by Finance through the service. */
export async function rateFor(
  h: Harness,
  userId: string,
  effectiveFrom: string,
  hourlyRate: string,
  billableHourlyRate: string | null = null,
  currency: 'NPR' | 'INR' | 'USD' = 'NPR',
) {
  h.as(h.U.fin, 'finance');
  return h.rates.create(
    { userId, effectiveFrom, currency, hourlyRate, billableHourlyRate },
    randomUUID(),
  );
}

/** Puts `userId` on the project's team. */
export const addMember = (h: Harness, projectId: string, userId: string) =>
  sys(h, (tx) =>
    tx.execute(sql`INSERT INTO app.project_team_members (tenant_id, organization_id, project_id, user_id, project_role)
      VALUES (${h.scope.tenantId}, ${h.scope.organizationId}, ${projectId}, ${userId}, 'Engineer')`),
  );

/**
 * A new operations officer of the engineering department (line manager U.head) on the project's team, with a rate
 * card row from 2026-01-01 when `rate` is given: a test that depends on a rate makes its own person.
 */
export async function newEmployee(
  h: Harness,
  projectId: string,
  rate?: { hourly: string; billable?: string | null },
): Promise<string> {
  const userId = await h.newStaff('operations_officer', h.dept.eng);
  await addMember(h, projectId, userId);
  if (rate !== undefined)
    await rateFor(h, userId, '2026-01-01', rate.hourly, rate.billable ?? null);
  return userId;
}

/**
 * Runs `fn` with `spec` as the entity's published timesheet_entry workflow, then restores the version that was in
 * force. Written by SQL, not through ApprovalsAdminService, so a test can stand up a spec the publish checks would
 * refuse (the subject's own checks are what it tests). A request freezes its workflow version at submit, so requests
 * submitted inside `fn` keep `spec` after it returns.
 */
export async function withTimesheetSpec<T>(
  h: Harness,
  spec: WorkflowSpec,
  fn: () => Promise<T>,
): Promise<T> {
  const before = await sys(h, async (tx) => {
    const def = (
      await tx.execute<{ id: string; current_version_id: string }>(
        sql`SELECT id, current_version_id FROM app.workflow_definitions
             WHERE tenant_id = ${h.scope.tenantId} AND organization_id = ${h.scope.organizationId}
               AND key = ${TIMESHEET_ENTRY_DOCUMENT_TYPE}`,
      )
    ).rows[0]!;
    const version = await tx.execute<{ id: string }>(sql`INSERT INTO app.workflow_versions
        (tenant_id, organization_id, definition_id, version, status, spec, published_at)
      SELECT ${h.scope.tenantId}, ${h.scope.organizationId}, ${def.id}, max(version) + 1, 'published',
             ${JSON.stringify(spec)}::jsonb, now()
        FROM app.workflow_versions WHERE definition_id = ${def.id}
      RETURNING id`);
    await tx.execute(
      sql`UPDATE app.workflow_definitions SET current_version_id = ${version.rows[0]!.id} WHERE id = ${def.id}`,
    );
    return def;
  });
  try {
    return await fn();
  } finally {
    await sys(h, (tx) =>
      tx.execute(
        sql`UPDATE app.workflow_definitions SET current_version_id = ${before.current_version_id} WHERE id = ${before.id}`,
      ),
    );
  }
}

/** A step-up proof that passes: the bulk decisions of tests that are not about step-up. */
export const SIGNED_IN_RECENTLY = () => Promise.resolve();

export const entryBody = (
  projectId: string,
  over: Partial<TimesheetEntryInput> = {},
): TimesheetEntryInput => ({
  projectId,
  workDate: '2026-11-02',
  unit: 'hours',
  quantity: '8',
  billable: true,
  description: 'Built the checkout page',
  ...over,
});

/** `userId` (holding `role`) logs and submits an entry; returns the entry and its approval request id. */
export async function submittedEntry(
  h: Harness,
  userId: string,
  role: RoleKey,
  projectId: string,
  over: Partial<TimesheetEntryInput> = {},
) {
  h.as(userId, role);
  const draft = await h.entries.create(entryBody(projectId, over), randomUUID());
  const [submitted] = await h.entries.submit(
    [{ id: draft.id, expectedVersion: draft.version }],
    randomUUID(),
  );
  return { id: draft.id, requestId: submitted!.approvalRequestId! };
}

export const read = <T>(h: Harness, fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(h.db, h.scope, systemActor('test'), fn);

export async function entryRow(h: Harness, id: string) {
  const [row] = await read(h, (tx) =>
    tx.select().from(timesheetEntries).where(eq(timesheetEntries.id, id)),
  );
  return row!;
}

export const stepsOf = (h: Harness, requestId: string) =>
  read(h, (tx) =>
    tx
      .select({
        kind: approvalSteps.kind,
        roleKey: approvalSteps.roleKey,
        userId: approvalSteps.userId,
      })
      .from(approvalSteps)
      .where(eq(approvalSteps.requestId, requestId))
      .orderBy(asc(approvalSteps.seq)),
  );

export async function requestVersion(h: Harness, requestId: string): Promise<number> {
  const [row] = await read(h, (tx) =>
    tx
      .select({ version: approvalRequests.version })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, requestId)),
  );
  return row!.version;
}

/** The latest approval request of the entry. */
export async function latestRequestOf(h: Harness, entryId: string) {
  const [row] = await read(h, (tx) =>
    tx
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.documentType, TIMESHEET_ENTRY_DOCUMENT_TYPE),
          eq(approvalRequests.documentId, entryId),
        ),
      )
      .orderBy(desc(approvalRequests.submittedAt)),
  );
  return row!;
}

/** `userId` (holding `role`) acts on the request's active step at its current version, through the inbox route. */
export async function act(
  h: Harness,
  userId: string,
  role: RoleKey,
  requestId: string,
  action: 'approve' | 'return' | 'reject',
  comment?: string,
): Promise<ApprovalRequestDto> {
  const version = await requestVersion(h, requestId);
  h.as(userId, role);
  return h.approvals.act(
    requestId,
    { action, expectedVersion: version, ...(comment === undefined ? {} : { comment }) },
    randomUUID(),
  );
}

/** The HttpException `promise` rejects with; fails the test when it resolves. */
export async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

export const bodyOf = (e: HttpException) =>
  e.getResponse() as { code?: string; reason?: string; message?: string };
