// Real Postgres harness for the H15 approval and payout boundaries. It shares the approval engine, ledger,
// reporting-line queries, document policy and expense services; notifications and the role directory are captured.
import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  PEOPLE_PROPOSED_GRANTS,
  type AccessScope,
  type ExpenseClaimLineInput,
  type Permission,
  type RoleKey,
} from '@bos/contracts';
import {
  approvalRequests,
  approvalSteps,
  createCostCenter,
  createStaffUser,
  expenseClaims,
  expensePaymentHandoffs,
  notifications,
  outbox,
  postingEvents,
  scoped,
} from '@bos/db';
import { HttpException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import type { Principal } from '../../../platform/authz/principal';
import { tenantScopedPool, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import {
  EXPENSE_CLAIM_DOCUMENT_TYPE,
  EXPENSE_CLAIM_WORKFLOW_SPEC,
} from '../../access-settings/access-catalogue';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import type { ApprovalsNotify, UserNotice } from '../../approvals/ports';
import { ApprovalsService } from '../../approvals/requests.service';
import {
  addEmployee,
  addManagerRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  fakeCaller,
  HR_GRANTS,
  inTx,
  type Drizzle,
  type StructureWorld,
} from '../../employees/structure/test/harness';
import { ExpenseClaimDocumentPolicy } from '../expense-claim-document.policy';
import { ExpenseClaimSubject } from '../expense-claim.subject';
import { ExpenseClaimsService } from '../expense-claims.service';
import { ExpensePolicyService } from '../expense-policy';
import type { ExpensesCallerInfo } from '../expenses.caller';
import { ExpenseApprovalService } from '../approval/expense-approval.service';
import { ExpenseHandoffsService } from '../handoffs/expense-handoffs.service';
import { ExpensePayoutPort } from '../handoffs/expense-payout.port';
import { LedgerService } from '../../ledger/ledger.service';
import { renderEmail } from '../../../platform/notify/templates';
import type { EmployeesService } from '../../employees/employees.service';
import type { ReportingLineService } from '../../employees/structure/reporting-line.service';
import type { AdvancesService } from '../advances/travel-advances.service';

export const NOW = new Date('2026-12-07T06:00:00Z');
export const DAY = '2026-12-07';
const grantsOf = (role: RoleKey) =>
  new Map([
    ...Object.entries(DEFAULT_ROLE_PERMISSIONS[role]),
    ...Object.entries(PEOPLE_PROPOSED_GRANTS[role] ?? {}),
  ]) as Map<Permission, AccessScope>;

export interface ExpenseApprovalHarness {
  world: StructureWorld;
  db: Db;
  scope: TxScope;
  U: {
    employee: string;
    manager: string;
    accountant: string;
    accountant2: string;
    finance: string;
    management: string;
    founder: string;
    hr: string;
    other: string;
  };
  E: { employee: string; manager: string; accountant: string; other: string };
  roles: Partial<Record<RoleKey, string[]>>;
  notices: UserNotice[];
  notify: Pick<ApprovalsNotify, 'notifyUser' | 'notifyRole'>;
  reporting: ReportingLineService;
  caller: { current(): ExpensesCallerInfo };
  advances: AdvancesService | undefined;
  audit: AuditService;
  roleOf: (userId: string) => RoleKey;
  principalFor: (userId: string, role?: RoleKey) => Principal;
  as: (userId: string, role?: RoleKey) => void;
  requestAs: <T>(userId: string, role: RoleKey, fn: () => Promise<T>) => Promise<T>;
  setRoleUsers: (role: RoleKey, userIds: string[]) => void;
  claims: ExpenseClaimsService;
  approvals: ApprovalsService;
  subject: ExpenseClaimSubject;
  approval: ExpenseApprovalService;
  handoffs: ExpenseHandoffsService;
  payout: ExpensePayoutPort;
  costCenterId: string;
  categoryId: string;
  submittedClaim: (
    lines?: readonly Partial<ExpenseClaimLineInput>[],
    userId?: string,
    role?: RoleKey,
    advanceId?: string | null,
  ) => Promise<Awaited<ReturnType<ExpenseClaimsService['submit']>>>;
  decideAll: (requestId: string) => Promise<void>;
  read: <T>(fn: (tx: DbTransaction) => Promise<T>) => Promise<T>;
  row: (id: string) => Promise<typeof expenseClaims.$inferSelect>;
  noticesFor: (dedupeKey: string) => UserNotice[];
  done: () => Promise<void>;
}

interface ExpenseApprovalHarnessOptions {
  ledger?: LedgerService;
  captureNotifications?: boolean;
  createAdvances?: (deps: {
    db: Db;
    caller: { current(): ExpensesCallerInfo };
    employees: EmployeesService;
    reporting: ReportingLineService;
    settings: SettingsService;
    money: MoneyService;
    numbering: NumberingService;
    approvals: ApprovalsService;
    audit: AuditService;
    ledger: LedgerService;
    handoffs: ExpenseHandoffsService;
  }) => AdvancesService;
}

async function login(world: StructureWorld, role: RoleKey): Promise<string> {
  return (
    await createStaffUser(world.appPool, {
      ...world.scope,
      idpOrgId: world.idpOrgId,
      roleKeys: [role],
    })
  ).userId;
}

export async function setUp(
  drizzleDb: Drizzle,
  options: ExpenseApprovalHarnessOptions = {},
): Promise<ExpenseApprovalHarness> {
  const world = await createStructureWorld(drizzleDb);
  const db = drizzleDb({ client: tenantScopedPool(world.appPool) as never });
  world.db = db;
  const scope = world.scope;
  const current: { userId: string; role: RoleKey } = {
    userId: world.hrUserId,
    role: 'founder',
  };
  const roleByUser = new Map<string, RoleKey>();
  const principalOf = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: world.idpOrgId,
    roles: [current.role],
    departmentId: null,
    level: 'staff',
    status: 'active',
    grants: grantsOf(current.role),
  });
  const actorOf = () => ({
    kind: 'user' as const,
    id: current.userId,
    correlationId: `expense-approval-test:${randomUUID()}`,
  });
  const caller = {
    current: (): ExpensesCallerInfo => ({ scope, actor: actorOf(), principal: principalOf() }),
  };
  const as = (userId: string, role = roleByUser.get(userId) ?? 'operations_officer') => {
    current.userId = userId;
    current.role = role;
  };
  const requestAs = <T>(userId: string, role: RoleKey, fn: () => Promise<T>): Promise<T> => {
    as(userId, role);
    const principal = principalOf();
    return runWithRequestStore(`expense-approval:${randomUUID()}`, () => {
      bindIdentity({
        tenantId: principal.tenantId,
        organizationId: principal.organizationId,
        orgKind: principal.orgKind,
        partyId: principal.partyId,
        idpOrgId: principal.idpOrgId,
        userId: principal.zitadelUserId,
        roles: principal.roles,
        departmentId: principal.departmentId,
        tokenExp: Math.floor(Date.now() / 1000) + 300,
      });
      bindPrincipal(principal);
      return fn();
    });
  };
  const makeStaff = async (role: RoleKey, legalName: string, employee = false) => {
    const userId = await login(world, role);
    roleByUser.set(userId, role);
    const employeeRow = employee ? await addEmployee(world, { userId, legalName }) : null;
    return { userId, employeeId: employeeRow?.employeeId ?? '' };
  };

  const employee = await makeStaff('operations_officer', 'Anita Break', true);
  const manager = await makeStaff('operations_officer', 'Mina Manager', true);
  const accountant = await makeStaff('accountant', 'Asha Accountant', true);
  const accountant2 = await makeStaff('accountant', 'Amit Accountant');
  const finance = await makeStaff('finance', 'Fara Finance');
  const management = await makeStaff('management', 'Mohan Management');
  const founder = await makeStaff('founder', 'Firoz Founder');
  const hr = await makeStaff('hr', 'Hema HR');
  const other = await makeStaff('operations_officer', 'Oren Other', true);
  await addManagerRow(world, employee.employeeId, manager.employeeId, '2026-01-01');
  await addManagerRow(world, accountant.employeeId, manager.employeeId, '2026-01-01');

  const U = {
    employee: employee.userId,
    manager: manager.userId,
    accountant: accountant.userId,
    accountant2: accountant2.userId,
    finance: finance.userId,
    management: management.userId,
    founder: founder.userId,
    hr: hr.userId,
    other: other.userId,
  };
  const E = {
    employee: employee.employeeId,
    manager: manager.employeeId,
    accountant: accountant.employeeId,
    other: other.employeeId,
  };

  const roles: Partial<Record<RoleKey, string[]>> = {
    accountant: [U.accountant, U.accountant2],
    finance: [U.finance],
    management: [U.management],
    founder: [U.founder],
  };
  const notices: UserNotice[] = [];
  const captureNotice = async (tx: unknown, notice: UserNotice): Promise<void> => {
    notices.push(notice);
    if (!options.captureNotifications) return;
    const rendered =
      notice.email === undefined
        ? undefined
        : renderEmail(notice.email.template, notice.email.vars, {
            workspaceUrl: 'https://workspace.example.test',
            portalUrl: 'https://portal.example.test',
          });
    const scopedTx = tx as DbTransaction;
    await scopedTx
      .insert(notifications)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        userId: notice.userId,
        title: notice.title,
        body: notice.body,
        link: notice.link,
        dedupeKey: notice.dedupeKey,
      })
      .onConflictDoNothing({
        target: [notifications.tenantId, notifications.userId, notifications.dedupeKey],
      });
    if (notice.email !== undefined && rendered !== undefined)
      await scopedTx
        .insert(outbox)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          kind: 'email',
          template: notice.email.template,
          toUserId: notice.userId,
          toEmail: `user-${notice.userId}@example.test`,
          subject: rendered.subject,
          bodyText: rendered.text,
          bodyHtml: rendered.html,
          dedupeKey: `${notice.dedupeKey}:${notice.userId}`,
        })
        .onConflictDoNothing({ target: [outbox.tenantId, outbox.dedupeKey] });
  };
  const notify = {
    notifyUser: vi.fn((tx: unknown, notice: UserNotice) => captureNotice(tx, notice)),
    notifyRole: vi.fn(async (tx: unknown, role: RoleKey, notice: Omit<UserNotice, 'userId'>) => {
      if (!options.captureNotifications) return;
      for (const userId of roles[role] ?? []) await captureNotice(tx, { ...notice, userId });
    }),
  };
  const directory = {
    userIdsWithRole: vi.fn((_scope: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };
  const audit = new AuditService(db);
  const admin = new ApprovalsAdminService(db, audit, caller, () => NOW);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(caller), () => NOW);
  as(U.founder, 'founder');
  await admin.createWorkflow({
    key: EXPENSE_CLAIM_DOCUMENT_TYPE,
    name: 'Expense claim',
    spec: EXPENSE_CLAIM_WORKFLOW_SPEC,
  });
  await publisher.publish(EXPENSE_CLAIM_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

  const approvals = new ApprovalsService(
    db,
    audit,
    notify,
    directory,
    caller,
    () => NOW,
    new RoleCache(db),
  );
  const structureCaller = fakeCaller(world, HR_GRANTS);
  const structure = buildServices(world, structureCaller);
  const employees = structure.employees;
  const handoffs = new ExpenseHandoffsService(db, caller);
  const settings = new SettingsService(db);
  const money = new MoneyService(db, settings);
  const numbering = new NumberingService();
  const ledger = options.ledger ?? new LedgerService();
  const advances = options.createAdvances?.({
    db,
    caller,
    employees,
    reporting: structure.line,
    settings,
    money,
    numbering,
    approvals,
    audit,
    ledger,
    handoffs,
  });
  const expenseApproval = new ExpenseApprovalService(
    approvals,
    new SettingsService(db),
    employees,
    structure.line,
    ledger,
    handoffs,
    () => NOW,
    advances,
  );
  const unused = {} as never;
  const documents = new DocumentsService(db, unused, unused, unused, unused, audit);
  const costCenterId = (await createCostCenter(world.appPool, { ...scope, name: 'General' }))
    .costCenterId;
  const categoryId = randomUUID();
  await inTx(world, (tx) =>
    tx.execute(sql`WITH account AS (
      INSERT INTO app.expense_accounts (tenant_id, organization_id, code, name, status)
      VALUES (${scope.tenantId}, ${scope.organizationId}, 'EX-H15', 'Travel account', 'active')
      RETURNING id)
      INSERT INTO app.expense_categories (id, tenant_id, organization_id, name, expense_account_id,
        receipt_required, created_by)
      SELECT ${categoryId}, ${scope.tenantId}, ${scope.organizationId}, 'Travel', account.id, false, ${U.founder}
      FROM account`),
  );
  const claims = new ExpenseClaimsService(
    db,
    caller,
    employees,
    money,
    numbering,
    documents,
    new ExpensePolicyService(db),
    expenseApproval,
    approvals,
    structure.line,
    handoffs,
    () => NOW,
  );
  const receiptPolicy = new ExpenseClaimDocumentPolicy(db, claims);
  const subject = new ExpenseClaimSubject(expenseApproval, receiptPolicy);
  approvals.registerSubject(subject);
  const payout = new ExpensePayoutPort(audit);
  if (advances !== undefined) payout.registerAdvanceApplier(advances);
  as(U.employee);

  async function attachReceipt(claimId: string): Promise<string> {
    const documentId = randomUUID();
    await inTx(world, (tx) =>
      tx.execute(sql`INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${documentId}, ${scope.tenantId}, ${scope.organizationId}, 'expense_claim', ${claimId})`),
    );
    await inTx(world, (tx) =>
      tx.execute(sql`INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version,
        filename, declared_mime, size_bytes, storage_key, status)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${documentId}, 1, 'receipt.png', 'image/png', 68,
          ${`${scope.tenantId}/${randomUUID()}`}, 'clean')`),
    );
    return documentId;
  }

  async function submittedClaim(
    inputLines: readonly Partial<ExpenseClaimLineInput>[] = [{}],
    userId = U.employee,
    role: RoleKey = roleByUser.get(userId) ?? 'operations_officer',
    advanceId?: string | null,
  ) {
    return requestAs(userId, role, async () => {
      const employeeId = userId === U.accountant ? E.accountant : E.employee;
      const draft = await claims.create({ purpose: 'Client visit', costCenterId, employeeId });
      const lines: ExpenseClaimLineInput[] = [];
      for (const raw of inputLines) {
        const receipt = await attachReceipt(draft.id);
        lines.push({
          expenseDate: DAY,
          categoryId,
          paymentMethod: 'cash',
          currency: 'NPR',
          amount: '1500.00',
          taxAmount: '0',
          receiptDocumentIds: [receipt],
          ...raw,
        });
      }
      const saved = await claims.putLines(draft.id, { expectedVersion: draft.version, lines });
      const linked =
        advanceId === undefined
          ? saved
          : await claims.linkAdvance(draft.id, { expectedVersion: saved.version, advanceId });
      return claims.submit(draft.id, { expectedVersion: linked.version }, randomUUID());
    });
  }

  async function requestVersion(requestId: string) {
    const [row] = await inTx(world, (tx) =>
      tx
        .select({ version: approvalRequests.version })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, requestId)),
    );
    return row!.version;
  }

  async function decideAll(requestId: string): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
      const [request] = await inTx(world, (tx) =>
        tx
          .select({ status: approvalRequests.status, sodUserIds: approvalRequests.sodUserIds })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, requestId)),
      );
      if (!request || request.status !== 'pending') return;
      const [step] = await inTx(world, (tx) =>
        tx
          .select({ userId: approvalSteps.userId, roleKey: approvalSteps.roleKey })
          .from(approvalSteps)
          .where(and(eq(approvalSteps.requestId, requestId), eq(approvalSteps.status, 'active')))
          .orderBy(asc(approvalSteps.seq)),
      );
      if (!step) throw new Error('The current approval step is missing.');
      const [priorDecisions] = await inTx(world, (tx) =>
        tx
          .select({ userIds: sql<string[]>`array_agg(${approvalSteps.decidedBy})` })
          .from(approvalSteps)
          .where(
            and(
              eq(approvalSteps.requestId, requestId),
              sql`${approvalSteps.decidedBy} is not null`,
            ),
          ),
      );
      const excluded = new Set([...(request.sodUserIds ?? []), ...(priorDecisions?.userIds ?? [])]);
      const userId =
        step.userId ??
        (step.roleKey
          ? (roles[step.roleKey as RoleKey] ?? []).find((candidate) => !excluded.has(candidate))
          : undefined);
      if (!userId) throw new Error('The current approval step has no eligible test approver.');
      const role = roleByUser.get(userId);
      if (!role) throw new Error(`No role recorded for approver ${userId}.`);
      const expectedVersion = await requestVersion(requestId);
      await requestAs(userId, role, () =>
        approvals.act(requestId, { action: 'approve', expectedVersion }, randomUUID()),
      );
    }
    throw new Error('The expense claim route did not finish in six decisions.');
  }

  const read = <T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> => inTx(world, fn);
  const row = async (id: string) => {
    const [claim] = await inTx(world, (tx) =>
      tx
        .select()
        .from(expenseClaims)
        .where(scoped(scope).where(expenseClaims, eq(expenseClaims.id, id))),
    );
    if (!claim) throw new Error(`No expense claim ${id}.`);
    return claim;
  };

  return {
    world,
    db,
    scope,
    U,
    E,
    roles,
    notices,
    notify,
    reporting: structure.line,
    caller,
    advances,
    audit,
    roleOf: (userId) => roleByUser.get(userId) ?? 'operations_officer',
    principalFor: (userId, role = roleByUser.get(userId) ?? 'operations_officer') => {
      const prior = { ...current };
      current.userId = userId;
      current.role = role;
      const principal = principalOf();
      current.userId = prior.userId;
      current.role = prior.role;
      return principal;
    },
    as,
    requestAs,
    setRoleUsers: (role, userIds) => {
      roles[role] = userIds;
    },
    claims,
    approvals,
    subject,
    approval: expenseApproval,
    handoffs,
    payout,
    costCenterId,
    categoryId,
    submittedClaim,
    decideAll,
    read,
    row,
    noticesFor: (dedupeKey) => notices.filter((notice) => notice.dedupeKey === dedupeKey),
    done: () => closeStructureWorld(world),
  };
}

export async function httpErrorOf(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

export const claimPostings = (h: ExpenseApprovalHarness, claimId: string) =>
  h.read((tx) =>
    tx
      .select()
      .from(postingEvents)
      .where(
        and(eq(postingEvents.sourceType, 'expense_claim'), eq(postingEvents.sourceId, claimId)),
      ),
  );

export const claimHandoffs = (h: ExpenseApprovalHarness, claimId: string) =>
  h.read((tx) =>
    tx
      .select()
      .from(expensePaymentHandoffs)
      .where(
        and(
          eq(expensePaymentHandoffs.sourceType, 'expense_claim'),
          eq(expensePaymentHandoffs.sourceId, claimId),
        ),
      ),
  );
