// Shared integration-test setup of the projects module (P5-U3). Every projects test file builds one fixture in
// beforeAll. The test file opens the database itself (only *.test.ts files may import the raw driver, eslint
// no-restricted-imports), as projects-lifecycle.integration.test.ts does:
//   testDb = await createTestDatabase();
//   ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
//   appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
//   f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
// and ends the pools and drops the database in afterAll. The fixture holds a tenant with its entity,
// one staff user per role the projects stories name (plus two Project Managers with operations_head's PM grants:
// DEFAULT_ROLE_PERMISSIONS has no `pm` role key), a fake caller switched with `as(...)`, notify spies, the real
// lifecycle service wired to a real ApprovalsService (its role directory and token roles read `approverRoles`, its
// notices go to `approvalsNotify`, not `notify`; the project_cancellation workflow is published and its subject
// registered), and seeders: customers, a confirmed sales order with its schedule, an approved baseline
// budget, approval requests in any status, published workflows, and `seedProject(status)` that reaches any of the
// eight statuses through the lifecycle service itself (owner SQL only for what other modules will own: the
// approved budget and the approval requests).
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type ProjectStatus,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createParty, createStaffUser, createTenantWithEntity } from '@bos/db';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import {
  PROJECT_CANCELLATION_DOCUMENT_TYPE,
  PROJECT_CANCELLATION_WORKFLOW_SPEC,
} from '../../access-settings/access-catalogue';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { ProjectCancellationSubject } from '../project-cancellation.subject';
import { lockProject, withProjectTx } from '../project-lock';
import type { ProjectsCaller } from '../projects.caller';
import { ProjectsLifecycleService } from '../projects-lifecycle.service';

/** The people of the fixture. `pm` and `otherPm` hold operations_head's grants (projectManagerGrants). */
export const FIXTURE_PEOPLE = [
  'founder',
  'management',
  'pmo',
  'operations_head',
  'sales',
  'finance',
  'pm',
  'otherPm',
] as const;
export type FixturePerson = (typeof FIXTURE_PEOPLE)[number];

const ROLE_OF: Record<FixturePerson, RoleKey> = {
  founder: 'founder',
  management: 'management',
  pmo: 'pmo',
  operations_head: 'operations_head',
  sales: 'sales',
  finance: 'finance',
  pm: 'operations_head',
  otherPm: 'operations_head',
};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

export interface SeedProjectOptions {
  /** The project's manager (default `pm`). */
  pm?: FixturePerson;
  customerPartyId?: string;
  salesOrderId?: string | null;
  /** on_hold is reached from this status (default active). */
  heldFrom?: 'planned' | 'active';
}

export interface SeededProject {
  projectId: string;
  customerPartyId: string;
}

export interface ConfirmedSalesOrder {
  salesOrderId: string;
  quotationId: string;
  customerPartyId: string;
  /** The schedule: seq 1 advance 565.00, seq 2 delivery 565.00 (NPR, total 1130.00). */
  scheduleSeqs: number[];
}

export interface ProjectsFixture {
  db: Db;
  scope: TxScope;
  idpOrgId: string;
  users: Record<FixturePerson, string>;
  /** Who calls the service from now on. */
  as(person: FixturePerson): void;
  /** Any user with any role's grants, e.g. a user of no role (`asUser(id, 'sales')`). */
  asUser(userId: string, role: RoleKey): void;
  caller: ProjectsCaller;
  callerUserId(): string;
  notify: {
    notifyUser: ReturnType<typeof vi.fn>;
    notifyRole: ReturnType<typeof vi.fn>;
    nudge: ReturnType<typeof vi.fn>;
  };
  audit: AuditService;
  numbering: NumberingService;
  lifecycle: ProjectsLifecycleService;
  /** The approvals engine the lifecycle submits project_cancellation requests to (subject registered). */
  approvals: ApprovalsService;
  /**
   * Who holds which role for the approvals engine: its directory and the approver's token roles both read this.
   * Starts as each fixture person's own role; a test may add people (e.g. the PM as Management, to test SoD).
   */
  approverRoles: Partial<Record<RoleKey, string[]>>;
  /** The approvals engine's notices (kept apart from `notify` so counts there are unchanged). */
  approvalsNotify: {
    notifyUser: ReturnType<typeof vi.fn>;
    notifyRole: ReturnType<typeof vi.fn>;
  };
  /** A transaction as the system (seeding), with the bos.* settings the audit triggers need. */
  systemTx<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T>;
  /** A project transaction (lazy audit lock, 40P01 retry, pg-errors mapping) as the system. */
  projectTx<T>(fn: (tx: DbTransaction, actor: Actor) => Promise<T>): Promise<T>;
  seedCustomer(): Promise<string>;
  /** A confirmed sales order; `{ confirmed: false }` leaves it a draft (the confirming UPDATE is skipped). */
  seedConfirmedSalesOrder(
    customerPartyId?: string,
    options?: { confirmed?: boolean; supplyType?: 'goods' | 'service' | 'mixed' },
  ): Promise<ConfirmedSalesOrder>;
  /** An approved NPR 1,000 baseline budget of the project on an approved project_budget request (owner path). */
  seedApprovedBaseline(projectId: string): Promise<{ budgetId: string; approvalRequestId: string }>;
  /** An approval request as the engine leaves it, on a workflow of that document type made on first use. */
  insertApprovalRequest(input: {
    documentType: string;
    documentId: string;
    status: 'pending' | 'approved' | 'rejected' | 'blocked';
    requesterUserId?: string;
    facts?: Record<string, unknown>;
  }): Promise<string>;
  /** An approved uat_waiver request and its approved waiver of the project (a UAT session is made for it). */
  seedApprovedUatWaiver(
    projectId: string,
  ): Promise<{ approvalRequestId: string; waiverId: string }>;
  /** A UAT session of the project with one open critical observation; returns the observation id. */
  seedOpenCriticalObservation(projectId: string): Promise<string>;
  /** Creates and publishes (by a second person) a workflow, as Founder then Management. */
  publishWorkflow(key: string, name: string, spec: unknown): Promise<void>;
  /** A project in `status`, reached through the lifecycle service as its PM. */
  seedProject(status: ProjectStatus, options?: SeedProjectOptions): Promise<SeededProject>;
  /** The project row as it is now. */
  readProject(projectId: string): Promise<Awaited<ReturnType<typeof lockProject>>>;
}

/** The connections the test file opens: drizzle over the bos_app pool, and the owner pool the db fixtures use. */
export interface ProjectsFixtureConnections {
  db: Db;
  ownerPool: Parameters<typeof createTenantWithEntity>[0];
}

export async function createProjectsFixture(
  connections: ProjectsFixtureConnections,
  entity?: Awaited<ReturnType<typeof createTenantWithEntity>>,
): Promise<ProjectsFixture> {
  const { db, ownerPool } = connections;

  const t = entity ?? (await createTenantWithEntity(ownerPool));
  const scope: TxScope = { tenantId: t.tenantId, organizationId: t.organizationId };
  const users = {} as Record<FixturePerson, string>;
  for (const person of FIXTURE_PEOPLE) {
    users[person] = (
      await createStaffUser(ownerPool, { ...t, roleKeys: [ROLE_OF[person]] })
    ).userId;
  }

  const current: { userId: string; role: RoleKey } = { userId: users.pm, role: 'operations_head' };
  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: t.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: grantsOf(current.role),
  });
  const caller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: current.userId, correlationId: 'projects-test' },
      principal: principalNow(),
    }),
  } as unknown as ProjectsCaller;
  const as = (person: FixturePerson) => {
    current.userId = users[person];
    current.role = ROLE_OF[person];
  };
  const asUser = (userId: string, role: RoleKey) => {
    current.userId = userId;
    current.role = role;
  };
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve()),
    notifyRole: vi.fn(() => Promise.resolve()),
    nudge: vi.fn(() => Promise.resolve()),
  };
  const audit = new AuditService(db);
  const numbering = new NumberingService();
  const approverRoles: Partial<Record<RoleKey, string[]>> = {};
  for (const person of FIXTURE_PEOPLE) {
    (approverRoles[ROLE_OF[person]] ??= []).push(users[person]);
  }
  const directory = {
    userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) =>
      Promise.resolve(approverRoles[role] ?? []),
    ),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };
  /** The fixture's caller, carrying in its token the roles the directory gives the current user. */
  const approvalsCaller = {
    current: () => {
      const c = caller.current();
      const roles = (Object.keys(approverRoles) as RoleKey[]).filter((r) =>
        (approverRoles[r] ?? []).includes(current.userId),
      );
      return { ...c, principal: { ...c.principal, roles } };
    },
  };
  const approvalsNotify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const approvals = new ApprovalsService(
    db,
    audit,
    approvalsNotify,
    directory,
    approvalsCaller,
    () => new Date(),
  );
  const lifecycle = new ProjectsLifecycleService(
    db,
    audit,
    numbering,
    caller,
    notify as unknown as NotifyService,
    undefined,
    approvals,
  );
  approvals.registerSubject(new ProjectCancellationSubject(lifecycle, audit));

  const systemTx = <T>(fn: (tx: DbTransaction) => Promise<T>) =>
    withTx(db, scope, systemActor('projects-fixture'), fn);
  const projectTx = <T>(fn: (tx: DbTransaction, actor: Actor) => Promise<T>) => {
    const actor = systemActor('projects-fixture');
    return withProjectTx(db, scope, actor, (tx) => fn(tx, actor));
  };
  const one = async (tx: DbTransaction, query: ReturnType<typeof sql>): Promise<string> => {
    const r = await tx.execute<{ id: string }>(query);
    const id = r.rows[0]?.id;
    if (id === undefined) throw new Error('the seed statement returned no id');
    return id;
  };

  const seedCustomer = async (): Promise<string> => {
    const { partyId } = await createParty(ownerPool, { tenantId: t.tenantId, kind: 'customer' });
    await systemTx(async (tx) => {
      await tx.execute(
        sql`INSERT INTO app.customers (id, tenant_id) VALUES (${partyId}, ${t.tenantId})`,
      );
      await tx.execute(sql`UPDATE app.parties
          SET legal_name = 'Acme Pvt. Ltd.', address_line = 'Durbar Marg 1', address_city = 'Kathmandu'
          WHERE tenant_id = ${t.tenantId} AND id = ${partyId}`);
    });
    return partyId;
  };

  let salesOrderSeq = 0;
  const seedConfirmedSalesOrder = async (
    customer?: string,
    options: { confirmed?: boolean; supplyType?: 'goods' | 'service' | 'mixed' } = {},
  ): Promise<ConfirmedSalesOrder> => {
    const customerPartyId = customer ?? (await seedCustomer());
    const tag = randomUUID().slice(0, 8);
    return systemTx(async (tx) => {
      const opportunityId = await one(
        tx,
        sql`INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
            VALUES (${t.tenantId}, ${t.organizationId}, ${`DEAL-${tag}`}, 'Acme website', ${customerPartyId})
            RETURNING id`,
      );
      const quotationId = await one(
        tx,
        sql`INSERT INTO app.quotations
              (tenant_id, organization_id, number, customer_party_id, opportunity_id, supply_type)
            VALUES (${t.tenantId}, ${t.organizationId}, ${`QT-${tag}`}, ${customerPartyId}, ${opportunityId},
                    ${options.supplyType ?? null})
            RETURNING id`,
      );
      const versionId = await one(
        tx,
        sql`INSERT INTO app.quotation_versions
              (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
            VALUES (${t.tenantId}, ${t.organizationId}, ${quotationId}, 1, 'NPR', '2026-11-09', '2026-12-09')
            RETURNING id`,
      );
      const salesOrderId = await one(
        tx,
        sql`INSERT INTO app.sales_orders
              (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id, currency,
               subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr, credit_days,
               supply_type)
            VALUES (${t.tenantId}, ${t.organizationId}, ${customerPartyId}, ${quotationId}, ${versionId}, 'NPR',
                    1000, 0, 1000, 130, 1130, 1, 1130, 30, ${options.supplyType ?? null})
            RETURNING id`,
      );
      for (const [seq, label, trigger] of [
        [1, 'Advance', 'advance'],
        [2, 'Delivery', 'delivery'],
      ] as const) {
        await tx.execute(sql`INSERT INTO app.billing_schedule_lines
            (tenant_id, organization_id, sales_order_id, seq, label, trigger, amount, amount_npr)
          VALUES (${t.tenantId}, ${t.organizationId}, ${salesOrderId}, ${seq}, ${label}, ${trigger}, 565, 565)`);
      }
      if (options.confirmed === false) {
        return { salesOrderId, quotationId, customerPartyId, scheduleSeqs: [1, 2] };
      }
      // The number and its parts as NumberingService would issue them (sales_orders_number_parts_check).
      salesOrderSeq += 1;
      await tx.execute(sql`UPDATE app.sales_orders
          SET status = 'confirmed', number = ${`SO-2083/84-${String(salesOrderSeq).padStart(5, '0')}`},
              seq = ${salesOrderSeq}, fiscal_year = '2083/84', confirmed_at = now(), version = version + 1
          WHERE id = ${salesOrderId}`);
      return { salesOrderId, quotationId, customerPartyId, scheduleSeqs: [1, 2] };
    });
  };

  /** Within `tx`: the request row on a (made-on-first-use) workflow of its document type. */
  const approvalRequestIn = async (
    tx: DbTransaction,
    input: Parameters<ProjectsFixture['insertApprovalRequest']>[0],
  ): Promise<string> => {
    const found = await tx.execute<{ id: string; current_version_id: string }>(
      sql`SELECT id, current_version_id FROM app.workflow_definitions
           WHERE tenant_id = ${t.tenantId} AND organization_id = ${t.organizationId} AND key = ${input.documentType}`,
    );
    let definitionId = found.rows[0]?.id;
    let versionId = found.rows[0]?.current_version_id;
    if (definitionId === undefined || versionId === undefined) {
      definitionId = await one(
        tx,
        sql`INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
            VALUES (${t.tenantId}, ${t.organizationId}, ${input.documentType}, ${input.documentType},
                    ${input.documentType})
            RETURNING id`,
      );
      versionId = await one(
        tx,
        sql`INSERT INTO app.workflow_versions
              (tenant_id, organization_id, definition_id, version, status, spec, published_at)
            VALUES (${t.tenantId}, ${t.organizationId}, ${definitionId}, 1, 'published',
                    ${JSON.stringify({ documentType: input.documentType, steps: [], rules: [] })}::jsonb, now())
            RETURNING id`,
      );
      await tx.execute(
        sql`UPDATE app.workflow_definitions SET current_version_id = ${versionId} WHERE id = ${definitionId}`,
      );
    }
    const decided = input.status === 'approved' || input.status === 'rejected';
    return one(
      tx,
      sql`INSERT INTO app.approval_requests
            (tenant_id, organization_id, definition_id, workflow_version_id, document_type, document_id,
             document_number, title, snapshot, snapshot_sha256, facts, requester_user_id, sod_user_ids, status,
             current_seq, decided_at)
          VALUES (${t.tenantId}, ${t.organizationId}, ${definitionId}, ${versionId}, ${input.documentType},
                  ${input.documentId}, 'DOC-1', 'Decision', '{}'::jsonb, decode(repeat('00', 32), 'hex'),
                  ${JSON.stringify(input.facts ?? {})}::jsonb, ${input.requesterUserId ?? users.management},
                  ARRAY[]::uuid[], ${input.status}, 1, ${decided ? sql`now()` : sql`NULL`})
          RETURNING id`,
    );
  };

  const insertApprovalRequest: ProjectsFixture['insertApprovalRequest'] = (input) =>
    systemTx((tx) => approvalRequestIn(tx, input));

  const seedApprovedBaseline = (projectId: string) =>
    projectTx(async (tx) => {
      await lockProject(tx, scope, projectId);
      const budgetId = await one(
        tx,
        sql`INSERT INTO app.project_budgets
              (tenant_id, organization_id, project_id, kind, revision_no, currency, fx_rate, total_amount,
               total_npr_equiv)
            VALUES (${t.tenantId}, ${t.organizationId}, ${projectId}, 'baseline', 0, 'NPR', 1, 1000.00, 1000.00)
            RETURNING id`,
      );
      await tx.execute(sql`INSERT INTO app.project_budget_lines
          (tenant_id, organization_id, budget_id, line_no, category, description, amount, npr_equiv)
        VALUES (${t.tenantId}, ${t.organizationId}, ${budgetId}, 1, 'labour', 'Engineering', 1000.00, 1000.00)`);
      const approvalRequestId = await approvalRequestIn(tx, {
        documentType: 'project_budget',
        documentId: budgetId,
        status: 'approved',
        facts: {
          amountNpr: '1000.00',
          budgetKind: 'baseline',
          requesterIsFounder: false,
          projectId,
        },
      });
      await tx.execute(sql`UPDATE app.project_budgets
          SET status = 'approved', submitted_at = now(), approved_at = now(),
              approval_request_id = ${approvalRequestId}, version = version + 1
          WHERE id = ${budgetId}`);
      return { budgetId, approvalRequestId };
    });

  const seedUatSession = (tx: DbTransaction, projectId: string) =>
    one(
      tx,
      sql`INSERT INTO app.uat_sessions (tenant_id, organization_id, project_id, title)
          VALUES (${t.tenantId}, ${t.organizationId}, ${projectId}, 'Acceptance round') RETURNING id`,
    );

  const seedApprovedUatWaiver = (projectId: string) =>
    projectTx(async (tx) => {
      await lockProject(tx, scope, projectId);
      const waiverId = randomUUID();
      const sessionId = await seedUatSession(tx, projectId);
      const approvalRequestId = await approvalRequestIn(tx, {
        documentType: 'uat_waiver',
        documentId: waiverId,
        status: 'approved',
      });
      // As the UAT module will: a pending draft waiver covering one critical observation (members are added only
      // while the waiver names no request), then approved on its request, then the observation waived by it.
      await tx.execute(sql`INSERT INTO app.uat_waivers
          (id, tenant_id, organization_id, project_id, uat_session_id, reason, amount_npr, critical_count,
           requested_by)
        VALUES (${waiverId}, ${t.tenantId}, ${t.organizationId}, ${projectId}, ${sessionId},
                'Customer accepts the known issue', 0, 1, ${users.pm})`);
      const observationId = await one(
        tx,
        sql`INSERT INTO app.uat_observations
              (tenant_id, organization_id, uat_session_id, severity, status, description)
            VALUES (${t.tenantId}, ${t.organizationId}, ${sessionId}, 'critical', 'open', 'Report is slow')
            RETURNING id`,
      );
      await tx.execute(sql`INSERT INTO app.uat_waiver_observations
          (tenant_id, organization_id, uat_session_id, waiver_id, observation_id)
        VALUES (${t.tenantId}, ${t.organizationId}, ${sessionId}, ${waiverId}, ${observationId})`);
      await tx.execute(sql`UPDATE app.uat_waivers
          SET status = 'approved', approval_request_id = ${approvalRequestId}, decided_at = now(),
              version = version + 1
          WHERE id = ${waiverId}`);
      await tx.execute(sql`UPDATE app.uat_observations
          SET status = 'waived', waiver_id = ${waiverId}, version = version + 1
          WHERE id = ${observationId}`);
      return { approvalRequestId, waiverId };
    });

  const seedOpenCriticalObservation = (projectId: string) =>
    projectTx(async (tx) => {
      await lockProject(tx, scope, projectId);
      const sessionId = await seedUatSession(tx, projectId);
      return one(
        tx,
        sql`INSERT INTO app.uat_observations
              (tenant_id, organization_id, uat_session_id, severity, status, description)
            VALUES (${t.tenantId}, ${t.organizationId}, ${sessionId}, 'critical', 'open', 'Login fails')
            RETURNING id`,
      );
    });

  const publishWorkflow = async (key: string, name: string, spec: unknown) => {
    const saved = { ...current };
    as('founder');
    const clock = () => new Date();
    const asApprovalsCaller: ConstructorParameters<typeof ApprovalsAdminService>[2] = caller;
    try {
      await new ApprovalsAdminService(db, audit, asApprovalsCaller, clock).createWorkflow({
        key,
        name,
        spec,
      });
      await new ApprovalsAdminService(db, audit, asSecondPerson(asApprovalsCaller), clock).publish(
        key,
        1,
        SKIP_LIVE_PUBLISHER_CHECK,
      );
    } finally {
      Object.assign(current, saved);
    }
  };

  // A new test entity has no workflows, so 0226's per-entity seed never reached it: publish the cancellation one.
  await publishWorkflow(
    PROJECT_CANCELLATION_DOCUMENT_TYPE,
    'Project cancellation',
    PROJECT_CANCELLATION_WORKFLOW_SPEC,
  );

  const readProject = (projectId: string) => projectTx((tx) => lockProject(tx, scope, projectId));

  const seedProject = async (
    status: ProjectStatus,
    options: SeedProjectOptions = {},
  ): Promise<SeededProject> => {
    const customerPartyId = options.customerPartyId ?? (await seedCustomer());
    const pm = options.pm ?? 'pm';
    const created = await projectTx((tx, actor) =>
      lifecycle.createProjectRows(tx, scope, actor, {
        name: 'Website rebuild',
        type: 'software',
        origin: 'manual',
        manualReason: 'No handover yet',
        customerPartyId,
        salesOrderId: options.salesOrderId ?? null,
        projectManagerUserId: users[pm],
      }),
    );
    const projectId = created.id;
    const result = { projectId, customerPartyId };
    if (status === 'draft') return result;

    const saved = { ...current };
    as(pm);
    const v = async () => (await readProject(projectId)).version;
    try {
      if (status === 'cancelled') {
        const approvalRequestId = await insertApprovalRequest({
          documentType: PROJECT_CANCELLATION_DOCUMENT_TYPE,
          documentId: projectId,
          status: 'approved',
          facts: { projectId, requesterIsFounder: false },
        });
        await projectTx((tx, actor) =>
          lifecycle.cancelFromApproval(tx, scope, actor, {
            projectId,
            approvalRequestId,
            reason: 'Customer withdrew',
          }),
        );
        return result;
      }
      await lifecycle.markPlanned(projectId, { expectedVersion: await v() });
      if (status === 'planned') return result;
      if (status === 'on_hold' && options.heldFrom === 'planned') {
        await lifecycle.hold(projectId, {
          expectedVersion: await v(),
          reason: 'Waiting on budget',
        });
        return result;
      }
      await seedApprovedBaseline(projectId);
      await projectTx((tx) =>
        lifecycle.recordBaselineApproved(tx, scope, { projectId, at: new Date() }),
      );
      await lifecycle.activate(projectId, { expectedVersion: await v() });
      switch (status) {
        case 'active':
          return result;
        case 'on_hold':
          await lifecycle.hold(projectId, { expectedVersion: await v(), reason: 'Site closed' });
          return result;
        case 'awaiting_customer':
          await lifecycle.awaitCustomer(projectId, {
            expectedVersion: await v(),
            reason: 'Waiting for content',
          });
          return result;
        default:
          break;
      }
      await lifecycle.moveToUat(projectId, { expectedVersion: await v() });
      if (status === 'uat') return result;
      for (const item of [
        'deliverables_accepted',
        'uat_signed_off',
        'billing_complete',
        'support_handover',
        'profitability_reviewed',
      ] as const) {
        await lifecycle.completeClosureItem(projectId, { expectedVersion: await v(), item });
      }
      await lifecycle.complete(projectId, { expectedVersion: await v() });
      return result;
    } finally {
      Object.assign(current, saved);
    }
  };

  return {
    db,
    scope,
    idpOrgId: t.idpOrgId,
    users,
    as,
    asUser,
    caller,
    callerUserId: () => current.userId,
    notify,
    audit,
    numbering,
    lifecycle,
    approvals,
    approverRoles,
    approvalsNotify,
    systemTx,
    projectTx,
    seedCustomer,
    seedConfirmedSalesOrder,
    seedApprovedBaseline,
    insertApprovalRequest,
    seedApprovedUatWaiver,
    seedOpenCriticalObservation,
    publishWorkflow,
    seedProject,
    readProject,
  };
}
