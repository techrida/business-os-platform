// Real-database fixture for the payroll outputs integration suites (P7 unit F32). It builds one tenant on the
// F07 loader harness's database (live books, chart and roles), then adds the people, employees, payroll configuration,
// salaries, locked registers, advances, payouts, batch, proof files and bank services the F32 flows use.
import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import {
  DEFAULT_ROLE_PERMISSIONS,
  PAYROLL_RUN_DOCUMENT_TYPE,
  type CreateEmployeeBankAccountBody,
  type CreatePayrollRunBody,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  advanceLedgerEntries,
  approvalRequests,
  approvalSteps,
  attendancePeriods,
  costCenters,
  createCompanyBankAccount,
  createStaffUser,
  documentVersions,
  documents as documentsTable,
  employees,
  expensePaymentHandoffs,
  fiscalPeriods,
  fiscalYears,
  glAccountLinks,
  glAccounts,
  payrollComponentVersions,
  payrollComponents,
  payrollInputLines,
  payrollInputRegisters,
  payrollRuns,
  postingRuleSets,
  rolePermissions,
  salaryStructures,
  scoped,
  travelAdvances,
  users as usersTable,
} from '@bos/db';
import { ForbiddenException } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from '../../../../test/e2e/support/node-drizzle';

import { MemoryLinkStore } from '../../../testing/test/memory-link-store';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import { FieldKeyring } from '../../../platform/config/config';
import { FieldCipher } from '../../../platform/crypto/field-cipher';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { SignedLinks } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import { EventsService } from '../../../platform/events/events.service';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  currentPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { PAYROLL_RUN_WORKFLOW_SPEC } from '../../../../../../tools/seed-zitadel/src/workflow-specs';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { BankBookService } from '../../bank/bank-book.service';
import { BankCaller } from '../../bank/bank.caller';
import { BankReconciliationReader } from '../../bank/reconciliations/bank-reconciliation.reader';
import { BankReconciliationsCaller } from '../../bank/reconciliations/bank-reconciliations.caller';
import { BankReconciliationsService } from '../../bank/reconciliations/bank-reconciliations.service';
import { BankStatementsCaller } from '../../bank/statements/bank-statements.caller';
import { BankStatementsService } from '../../bank/statements/bank-statements.service';
import {
  BankStatementDocumentOwnerPolicy,
  drizzleBankAccountHeadLoader,
} from '../../bank/statements/bank-statement-owner.policy';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { EmployeesCaller } from '../../employees/employees.caller';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../employees/structure/structure-read.service';
import { ExpensesCaller } from '../../expenses/expenses.caller';
import { AdvancesService } from '../../expenses/advances/travel-advances.service';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import { GlBooksCaller } from '../../gl/books/gl-books.caller';
import { AdviserSignoffsService } from '../../gl/books/adviser-signoffs.service';
import { ExampleConfigRegistry } from '../../gl/engine/example-config.registry';
import {
  createLoaderHarness,
  type LoaderHarness,
  type World as GlWorld,
} from '../../gl/loaders/test/harness';
import { LedgerService } from '../../ledger/ledger.service';
import { CompanyAccountsLookup } from '../../company-accounts/company-accounts.lookup';
import { EmployeePayeeHandler } from '../../payouts/employee/employee-payee.handler';
import {
  EmployeePayoutDocumentOwnerPolicy,
  drizzleEmployeeOpenHandoffLoader,
} from '../../payouts/employee/employee-payout-owner.policy';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { PayoutsCaller } from '../../payouts/payouts.caller';
import { PayoutsService } from '../../payouts/payouts.service';
import {
  PayoutBatchDocumentOwnerPolicy,
  drizzlePayoutBatchHeadLoader,
} from '../../payouts/batches/payout-batch-owner.policy';
import { PayoutBatchesService } from '../../payouts/batches/payout-batches.service';
import {
  PayoutDocumentOwnerPolicy,
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
} from '../../payouts/payout-owner.policy';
import { VendorPayeeHandler } from '../../payouts/vendor-payee.handler';
import { PayrollLockedCheck } from '../config/payroll-locked-check';
import {
  payrollComponentVersionsExampleSource,
  payrollTablesExampleSource,
} from '../config/payroll-example.sources';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import { PayrollCalculator } from '../runs/payroll-calculator';
import { PayrollRunsCaller } from '../runs/payroll-runs.caller';
import { PayrollRunsModule } from '../runs/payroll-runs.module';
import { PayrollRunsService } from '../runs/payroll-runs.service';
import { PayrollOutputsService } from './payroll-outputs.service';
import { PayrollOutputsCaller } from './payroll-outputs.caller';
import { PayrollRecoveryHook } from './payroll-recovery.hook';
import { PayrollTieOut } from './payroll-tie-out';
import { PayrollTieOutModule } from './payroll-tie-out.module';
import { SalaryPayoutBranch } from './salary-payout.branch';
import {
  drizzleSalaryPayoutHeadLoader,
  SalaryPayoutDocumentOwnerPolicy,
} from './salary-payout-owner.policy';

export type FixtureUserKey = 'founder1' | 'prep1' | 'conf1' | 'accountant1';

export interface FixtureUser {
  key: FixtureUserKey;
  id: string;
  role: RoleKey;
  principal: Principal;
}

export interface LockedRunOptions {
  withRecovery?: boolean;
  noBankFor?: boolean;
  isTrial?: boolean;
  calculatedOnly?: boolean;
}

export interface RunFixture {
  runId: string;
  periodId: string;
  periodName: string;
  startDate: string;
  endDate: string;
  registerId: string;
  attendancePeriodId: string;
  employeeIds: { E1: string; E2: string; E3?: string };
  advance?: { id: string; handoffId: string; amount: string };
}

export interface PayrollOutputsFixture {
  harness: LoaderHarness;
  db: LoaderHarness['db'];
  appPool: LoaderHarness['appPool'];
  world: GlWorld;
  scope: TxScope;
  idpOrgId: string;
  today: string;
  now: Date;
  users: Record<FixtureUserKey, FixtureUser>;
  employees: { E1: string; E2: string; E3: string };
  components: {
    basic: string;
    ssfEe: string;
    ssfEr: string;
    tds: string;
    advRec: string;
    versionIds: string[];
  };
  banks: { pay: string; ops: string; usdPay: string };
  vendorPayout: { payoutId: string; lineId: string };
  audit: AuditService;
  ledger: LedgerService;
  documents: DocumentsService;
  advances: AdvancesService;
  payouts: PayoutsService;
  batches: PayoutBatchesService;
  outputs: PayrollOutputsService;
  runs: PayrollRunsService;
  bankStatements: BankStatementsService;
  bankReconciliations: BankReconciliationsService;
  signoffs: AdviserSignoffsService;
  asUser: <T>(user: FixtureUserKey, fn: () => Promise<T>) => Promise<T>;
  read: <T>(fn: (tx: Parameters<Parameters<typeof withTx>[3]>[0]) => Promise<T>) => Promise<T>;
  withTxAs: <T>(
    key: FixtureUserKey,
    fn: (tx: Parameters<Parameters<typeof withTx>[3]>[0]) => Promise<T>,
  ) => Promise<T>;
  createLockedRun: (options?: LockedRunOptions) => Promise<RunFixture>;
  approveRequest: (requestId: string) => Promise<void>;
  lockExistingRun: (runId: string) => Promise<void>;
  uploadProof: (runId: string, name?: string) => Promise<{ documentId: string; versionId: string }>;
  payRun: (
    run: RunFixture,
    options?: { referencePrefix?: string },
  ) => Promise<{
    batch: Awaited<ReturnType<PayrollOutputsService['createPayoutBatch']>>;
    proofDocumentId: string;
    exported: Awaited<ReturnType<PayoutBatchesService['export']>>;
    confirmed: Awaited<ReturnType<PayoutBatchesService['confirm']>>;
  }>;
  seedDisbursedAdvance: (
    employeeId: string,
    amount: string,
    options?: { recoveryHandoff?: boolean },
  ) => Promise<{ id: string; handoffId?: string }>;
  markVersionClean: (documentId: string, versionId?: string) => Promise<void>;
  setSetting: (key: 'expense.advance.write_off_enabled', value: boolean) => Promise<void>;
  setVersionsExample: (ids: readonly string[], isExample: boolean) => Promise<void>;
  createAdviserSignoffDocument: () => Promise<string>;
  readDocumentText: (documentId: string) => Promise<string>;
  close: () => Promise<void>;
}

const DEFAULT_PROOF_BYTES = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1015, 0x20)]);

const LINK_SECRET = '0123456789abcdef'.repeat(4);
const BANK_ACCOUNT_NUMBER = (last4: string) => `001234567890${last4}`;

function grantMap(role: RoleKey, extra: readonly Permission[] = []): Map<Permission, Scope> {
  const grants = new Map<Permission, Scope>();
  for (const [permission, scope] of Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) {
    if (scope !== undefined) grants.set(permission as Permission, scope);
  }
  for (const permission of extra) grants.set(permission, 'all');
  return grants;
}

export async function createPayrollOutputsFixture(): Promise<PayrollOutputsFixture> {
  const harness = await createLoaderHarness(drizzle);
  const db = harness.db;
  const world = await harness.newWorld();
  const scope = world.scope;
  const idpOrgId = world.idpOrgId;
  const now = new Date('2027-01-20T06:00:00Z');
  const today = '2027-01-20';
  const read = <T>(fn: (tx: Parameters<Parameters<typeof withTx>[3]>[0]) => Promise<T>) =>
    withTx(db, scope, systemActor('f32-fixture'), fn);

  await harness.seedBooks(world, { state: 'live' });
  await read(async (tx) => {
    await tx
      .update(postingRuleSets)
      .set({ isExample: false })
      .where(scoped(scope).where(postingRuleSets));
  });

  const audit = new AuditService(db);
  const settings = new SettingsService(db);
  const money = new MoneyService(db, settings);
  const numbering = new NumberingService();
  const ledger = harness.ledger;

  // Users of the suite.
  const roleMembers = new Map<RoleKey, string[]>();
  async function makeUser(
    key: FixtureUserKey,
    role: RoleKey,
    extras: readonly Permission[] = [],
  ): Promise<FixtureUser> {
    const { userId } = await createStaffUser(harness.appPool, {
      ...scope,
      idpOrgId,
      roleKeys: [role],
    });
    await read((tx) =>
      tx
        .update(usersTable)
        .set({ displayName: `F32 ${key}` })
        .where(and(eq(usersTable.tenantId, scope.tenantId), eq(usersTable.id, userId))),
    );
    const grants = grantMap(role, extras);
    const principal: Principal = {
      userId,
      zitadelUserId: `f32-${userId}`,
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      orgKind: 'staff',
      partyId: null,
      idpOrgId,
      roles: [role],
      departmentId: null,
      level: 'staff',
      status: 'active',
      grants,
    };
    roleMembers.set(role, [...(roleMembers.get(role) ?? []), userId]);
    return { key, id: userId, role, principal };
  }

  const users = {} as Record<FixtureUserKey, FixtureUser>;
  users.founder1 = await makeUser('founder1', 'founder');
  users.prep1 = await makeUser('prep1', 'finance', [
    'payroll.run.prepare',
    'payroll.run.read',
    'payroll.payout.read',
    'payroll.report.read',
  ]);
  users.conf1 = await makeUser('conf1', 'finance', ['payroll.payout.read']);
  users.accountant1 = await makeUser('accountant1', 'accountant', [
    'audit.read',
    'audit.export',
    'expense.read',
  ]);

  // Role permission rows for service code that reads live grants.
  await read(async (tx) => {
    for (const [roleKey, roleUsers] of roleMembers) {
      void roleUsers;
      for (const [permission, scopeValue] of Object.entries(DEFAULT_ROLE_PERMISSIONS[roleKey])) {
        if (scopeValue === undefined) continue;
        await tx
          .insert(rolePermissions)
          .values({
            tenantId: scope.tenantId,
            roleKey,
            permission: permission as Permission,
            scope: scopeValue,
            seeded: false,
          })
          .onConflictDoNothing();
      }
    }
  });

  const asUser = <T>(key: FixtureUserKey, fn: () => Promise<T>): Promise<T> => {
    const user = users[key];
    const p = user.principal;
    return runWithRequestStore(`f32-${randomUUID()}`, () => {
      bindIdentity({
        tenantId: p.tenantId,
        organizationId: p.organizationId,
        orgKind: p.orgKind,
        partyId: p.partyId,
        idpOrgId: p.idpOrgId,
        userId: p.zitadelUserId,
        roles: p.roles,
        departmentId: p.departmentId,
        tokenExp: Math.floor(Date.now() / 1000) + 300,
      });
      bindPrincipal(p);
      return fn();
    });
  };

  const currentInfo = () => {
    const p = currentPrincipal();
    if (p === undefined) throw new Error('fixture: no principal bound');
    return {
      scope: { tenantId: p.tenantId, organizationId: p.organizationId },
      actor: { kind: 'user' as const, id: p.userId, correlationId: `f32-${randomUUID()}` },
      principal: p,
    };
  };
  const actorOf = (key: FixtureUserKey): Actor => ({
    kind: 'user',
    id: users[key].id,
    correlationId: `f32-${randomUUID()}`,
  });
  const genericCaller = { current: currentInfo };

  const directory = {
    userIdsWithRole: (_scope: TxScope, role: RoleKey) =>
      Promise.resolve(roleMembers.get(role) ?? []),
    resolve: () => Promise.resolve(null),
    emailOf: () => Promise.resolve(null),
  } as unknown as UserDirectory;
  const notify = {
    notifyUser: () => Promise.resolve(undefined),
    notifyRole: () => Promise.resolve(undefined),
    nudge: () => Promise.resolve(undefined),
  } as unknown as NotifyService;

  // GL accounts for payroll components and bank accounts.
  const glAccountsCreated = await read(async (tx) => {
    const mk = async (
      code: string,
      name: string,
      type: 'asset' | 'liability' | 'expense',
      normalSide: 'debit' | 'credit',
    ) => {
      const [row] = await tx
        .insert(glAccounts)
        .values({
          ...scope,
          code,
          name,
          type,
          normalSide,
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id });
      if (row === undefined) throw new Error(`fixture: GL account ${code} not created`);
      return row.id;
    };
    const expense = await mk('F32-EXP', 'Payroll expense', 'expense', 'debit');
    const liability = await mk('F32-LIAB', 'Payroll deductions payable', 'liability', 'credit');
    const bankPay = await mk('F32-BANK-PAY', 'Payroll bank account', 'asset', 'debit');
    const bankOps = await mk('F32-BANK-OPS', 'Operating bank account', 'asset', 'debit');
    return { expense, liability, bankPay, bankOps };
  });

  const payBank = await createCompanyBankAccount(harness.appPool, {
    ...scope,
    name: 'PAY-NPR',
    bankName: 'Payroll Bank',
    last4: 'PAY1',
    currency: 'NPR',
  });
  const opsBank = await createCompanyBankAccount(harness.appPool, {
    ...scope,
    name: 'OPS-NPR',
    bankName: 'Operating Bank',
    last4: 'OPS1',
    currency: 'NPR',
  });
  const usdPayBank = await createCompanyBankAccount(harness.appPool, {
    ...scope,
    name: 'PAY-USD',
    bankName: 'Payroll Bank',
    last4: 'USD1',
    currency: 'USD',
  });
  await read(async (tx) => {
    await tx.insert(glAccountLinks).values([
      {
        ...scope,
        ownerType: 'company_bank_account',
        ownerId: payBank.id,
        purpose: 'bank',
        glAccountId: glAccountsCreated.bankPay,
      },
      {
        ...scope,
        ownerType: 'company_bank_account',
        ownerId: opsBank.id,
        purpose: 'bank',
        glAccountId: glAccountsCreated.bankOps,
      },
    ]);
  });
  const bankBook = new BankBookService(db, new BankCaller(), audit);
  await asUser('founder1', () =>
    bankBook.markPayroll(payBank.id, { isPayrollAccount: true }, randomUUID()),
  );
  await asUser('founder1', () =>
    bankBook.markPayroll(usdPayBank.id, { isPayrollAccount: true }, randomUUID()),
  );

  // A recorded vendor payout, as the non-salary control row of the audit trail.
  const vendorPayout = await read(async (tx) => {
    const vbank = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.vendor_bank_accounts
        (tenant_id, vendor_id, bank_name, account_name, account_number_enc, account_fingerprint, last4,
         status, proposed_by, proposed_via)
      VALUES (${scope.tenantId}, ${world.vendorId}, 'Vendor Bank', 'Everest Suppliers',
              '\x01'::bytea, ${`f32-vendor-${randomUUID()}`}, '4321', 'proposed', ${world.user.id}, 'staff')
      RETURNING id`);
    const vendorBankId = vbank.rows[0]!.id;
    const req = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.payment_requests
        (tenant_id, organization_id, vendor_id, payment_type, currency, total_amount, from_bank_account_id,
         vendor_bank_account_id, bank_last4, status, requested_by)
      VALUES (${scope.tenantId}, ${scope.organizationId}, ${world.vendorId}, 'settlement', 'NPR', '250.00',
              ${opsBank.id}, ${vendorBankId}, '4321', 'approved', ${world.user.id})
      RETURNING id`);
    const requestId = req.rows[0]!.id;
    const payout = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.payouts
        (tenant_id, organization_id, payee_kind, vendor_id, payment_request_id, direction, method,
         from_bank_account_id, payee_bank_last4, currency, amount, paid_on, status, recorded_by)
      VALUES (${scope.tenantId}, ${scope.organizationId}, 'vendor', ${world.vendorId}, ${requestId}, 'pay',
              'bank_transfer', ${opsBank.id}, '4321', 'NPR', '250.00', ${today}, 'recorded', ${world.user.id})
      RETURNING id`);
    const payoutId = payout.rows[0]!.id;
    const line = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.payout_lines
        (tenant_id, organization_id, payout_id, line_no, source_kind, amount)
      VALUES (${scope.tenantId}, ${scope.organizationId}, ${payoutId}, 1, 'advance', '250.00')
      RETURNING id`);
    return { payoutId, lineId: line.rows[0]!.id };
  });

  // Employees (H02 records and bank accounts).
  const employeesCaller = new EmployeesCaller();
  const reporting = new ReportingLineService();
  const structureRead = new StructureReadService(db, employeesCaller, reporting);
  const employeesService = new EmployeesService(db, employeesCaller, audit, structureRead);
  const keyring = new FieldKeyring(
    'f32-fixture',
    'f32-fixture',
    new Map([['f32-fixture', randomBytes(32)]]),
  );
  const cipher = new FieldCipher(keyring);
  const bankAccounts = new EmployeeBankAccountsService(
    db,
    employeesCaller,
    cipher,
    audit,
    employeesService,
  );
  const employeeIds = await read(async (tx) => {
    const insert = async (employeeNo: string, legalName: string) => {
      const [row] = await tx
        .insert(employees)
        .values({
          ...scope,
          employeeNo,
          legalName,
          status: 'active',
          joinDate: '2025-01-01',
        })
        .returning({ id: employees.id });
      if (row === undefined) throw new Error('fixture: employee not created');
      return row.id;
    };
    return {
      E1: await insert('E-001', 'Employee One'),
      E2: await insert('E-002', 'Employee Two'),
      E3: await insert('E-003', 'Employee Three'),
    };
  });
  await asUser('founder1', () =>
    bankAccounts.create(
      employeeIds.E1,
      {
        bankName: 'Nabil Bank',
        branch: 'Thamel',
        accountName: 'Employee One',
        accountNumber: BANK_ACCOUNT_NUMBER('1111'),
        isPrimary: true,
      } satisfies CreateEmployeeBankAccountBody,
      randomUUID(),
    ),
  );
  await asUser('founder1', () =>
    bankAccounts.create(
      employeeIds.E2,
      {
        bankName: 'Nabil Bank',
        branch: 'Thamel',
        accountName: 'Employee Two',
        accountNumber: BANK_ACCOUNT_NUMBER('2222'),
        isPrimary: true,
      } satisfies CreateEmployeeBankAccountBody,
      randomUUID(),
    ),
  );

  // Components, versions, structure and salaries.
  const seeded = await read(async (tx) => {
    const component = async (
      code: string,
      name: string,
      kind: 'earning' | 'deduction' | 'employer_contribution' | 'recovery',
      calc: 'fixed' | 'formula',
      tags: string[],
      sort: number,
      formula: string | null = null,
    ) => {
      const [row] = await tx
        .insert(payrollComponents)
        .values({ ...scope, code, name, kind, calc, tags, sort })
        .returning({ id: payrollComponents.id });
      if (row === undefined) throw new Error(`fixture: component ${code} not created`);
      const [version] = await tx
        .insert(payrollComponentVersions)
        .values({
          ...scope,
          componentId: row.id,
          effectiveFrom: '2026-01-01',
          formula,
          params: {},
          isExample: false,
          createdBy: users.founder1.id,
        })
        .returning({ id: payrollComponentVersions.id });
      if (version === undefined) throw new Error(`fixture: version ${code} not created`);
      await tx.insert(glAccountLinks).values({
        ...scope,
        ownerType: 'payroll_component',
        ownerId: row.id,
        purpose: kind === 'deduction' || kind === 'employer_contribution' ? 'liability' : 'expense',
        glAccountId:
          kind === 'deduction' || kind === 'employer_contribution'
            ? glAccountsCreated.liability
            : glAccountsCreated.expense,
      });
      if (kind === 'employer_contribution') {
        await tx.insert(glAccountLinks).values({
          ...scope,
          ownerType: 'payroll_component',
          ownerId: row.id,
          purpose: 'expense',
          glAccountId: glAccountsCreated.expense,
        });
      }
      return { id: row.id, versionId: version.id };
    };
    const basic = await component('BASIC', 'Basic salary', 'earning', 'fixed', [], 10);
    const ssfEe = await component('SSF_EE', 'SSF employee', 'deduction', 'fixed', ['ssf'], 20);
    const ssfEr = await component(
      'SSF_ER',
      'SSF employer',
      'employer_contribution',
      'fixed',
      ['ssf'],
      30,
    );
    const tds = await component('TDS', 'TDS on salary', 'deduction', 'fixed', ['tds'], 40);
    const advRec = await component(
      'ADV_REC',
      'Advance recovery',
      'recovery',
      'formula',
      [],
      50,
      'advance_recovery',
    );
    const componentIds = [basic.id, ssfEe.id, ssfEr.id, tds.id, advRec.id];
    const [structureRow] = await tx
      .insert(salaryStructures)
      .values({
        ...scope,
        name: 'Staff',
        components: componentIds.map((id) => ({ componentId: id })),
      })
      .returning({ id: salaryStructures.id });
    if (structureRow === undefined) throw new Error('fixture: salary structure not created');
    const structureId = structureRow.id;
    const salary = async (employeeId: string, amounts: Record<string, string>) => {
      await tx.execute(sql`
        INSERT INTO app.employee_salaries
          (tenant_id, organization_id, employee_id, effective_from, structure_id, amounts, status, requested_by)
        VALUES (${scope.tenantId}, ${scope.organizationId}, ${employeeId}, '2026-01-01', ${structureId},
                ${JSON.stringify(
                  Object.entries(amounts).map(([componentId, amount]) => ({ componentId, amount })),
                )}::jsonb, 'active', ${users.founder1.id})`);
    };
    await salary(employeeIds.E1, {
      [basic.id]: '55000.00',
      [ssfEe.id]: '5000.00',
      [ssfEr.id]: '2000.00',
      [tds.id]: '1000.00',
    });
    await salary(employeeIds.E2, {
      [basic.id]: '33000.00',
      [ssfEe.id]: '3000.00',
      [ssfEr.id]: '1200.00',
    });
    await salary(employeeIds.E3, { [basic.id]: '10000.00' });
    return {
      basic: basic.id,
      ssfEe: ssfEe.id,
      ssfEr: ssfEr.id,
      tds: tds.id,
      advRec: advRec.id,
      versionIds: [basic, ssfEe, ssfEr, tds, advRec].map((c) => c.versionId),
    };
  });

  // Fiscal year and periods (period 2 covers today for reversals and write-offs).
  const periodDefs = [
    { name: 'Month 0', start: '2026-11-17', end: '2026-12-16', bsMonth: 7 },
    { name: 'Month 1', start: '2026-12-17', end: '2027-01-15', bsMonth: 8 },
    { name: 'Month 2', start: '2027-01-16', end: '2027-01-20', bsMonth: 9 },
    { name: 'Month 3', start: '2027-01-21', end: '2027-02-20', bsMonth: 10 },
    { name: 'Month 4', start: '2027-02-21', end: '2027-03-20', bsMonth: 11 },
    { name: 'Month 5', start: '2027-03-21', end: '2027-04-20', bsMonth: 12 },
    { name: 'Month 6', start: '2027-04-21', end: '2027-05-20', bsMonth: 1 },
    { name: 'Month 7', start: '2027-05-21', end: '2027-06-20', bsMonth: 2 },
    { name: 'Month 8', start: '2027-06-21', end: '2027-07-20', bsMonth: 3 },
    { name: 'Month 9', start: '2027-07-21', end: '2027-08-20', bsMonth: 4 },
    { name: 'Month 10', start: '2027-08-21', end: '2027-09-20', bsMonth: 5 },
  ];
  const fiscalPeriodsCreated = await read(async (tx) => {
    const [fy] = await tx
      .insert(fiscalYears)
      .values({
        ...scope,
        label: '2083/84',
        startDate: '2026-07-17',
        endDate: '2028-07-16',
      })
      .returning({ id: fiscalYears.id });
    if (fy === undefined) throw new Error('fixture: fiscal year not created');
    const out: { id: string; name: string; start: string; end: string }[] = [];
    for (const [index, def] of periodDefs.entries()) {
      const [row] = await tx
        .insert(fiscalPeriods)
        .values({
          ...scope,
          fiscalYearId: fy.id,
          periodNo: index + 1,
          bsYear: 2083,
          bsMonth: def.bsMonth,
          name: def.name,
          startDate: def.start,
          endDate: def.end,
        })
        .returning({ id: fiscalPeriods.id });
      if (row === undefined) throw new Error('fixture: fiscal period not created');
      out.push({ id: row.id, name: def.name, start: def.start, end: def.end });
    }
    return out;
  });
  let nextPeriod = 1;

  // Approvals and payroll workflow.
  const approvals = new ApprovalsService(
    db,
    audit,
    notify,
    directory,
    genericCaller,
    () => now,
    new RoleCache(db),
  );
  const admin = new ApprovalsAdminService(db, audit, genericCaller, () => now);
  const publisher = new ApprovalsAdminService(db, audit, asSecondPerson(genericCaller), () => now);
  await asUser('founder1', () =>
    admin.createWorkflow({
      key: PAYROLL_RUN_DOCUMENT_TYPE,
      name: 'Payroll run',
      spec: PAYROLL_RUN_WORKFLOW_SPEC,
    }),
  );
  await asUser('founder1', () =>
    publisher.publish(PAYROLL_RUN_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK),
  );

  // Payroll inputs, advances, payout port.
  const inputsPort = new PayrollInputsPort(audit);
  const advances = new AdvancesService(
    db,
    new ExpensesCaller(),
    employeesService,
    reporting,
    settings,
    money,
    numbering,
    approvals,
    audit,
    ledger,
    () => now,
  );
  inputsPort.registerAdvanceRecovery(advances);
  const payoutPort = new ExpensePayoutPort(audit);
  payoutPort.registerAdvanceApplier(advances);

  const calculator = new PayrollCalculator(inputsPort);
  const runs = new PayrollRunsService(
    db,
    new PayrollRunsCaller(),
    audit,
    approvals,
    ledger,
    inputsPort,
    calculator,
    {
      add: () => Promise.resolve({ id: 'job' }),
      getJob: () => Promise.resolve(undefined),
    } as never,
  );
  new PayrollRunsModule(approvals, runs, new PayrollLockedCheck()).onModuleInit();

  // Documents, payouts, batches and payroll outputs.
  const storageRoot = await mkdtemp(join(tmpdir(), 'bos-f32-'));
  const storage = new DiskStorageAdapter(storageRoot);
  const authzPort = {
    assert(action: Permission, ref?: Parameters<typeof can>[2]): void {
      const p = currentPrincipal();
      const decision = p === undefined ? undefined : can(p, action, ref);
      if (decision?.allowed !== true) {
        throw new ForbiddenException({
          code: 'forbidden',
          message: 'Forbidden',
          reason: p === undefined ? 'no_permission' : (decision?.reason ?? 'no_permission'),
        });
      }
    },
  };
  const documents = new DocumentsService(
    db,
    storage,
    new SignedLinks(LINK_SECRET, new MemoryLinkStore(), () => Date.now()),
    { add: () => Promise.resolve({}) } as never,
    authzPort,
    audit,
  );
  documents.registerOwner(
    new EmployeePayoutDocumentOwnerPolicy(drizzleEmployeeOpenHandoffLoader(db)),
  );
  documents.registerOwner(new SalaryPayoutDocumentOwnerPolicy(drizzleSalaryPayoutHeadLoader(db)));
  documents.registerOwner(new PayoutBatchDocumentOwnerPolicy(drizzlePayoutBatchHeadLoader(db)));
  documents.registerOwner(
    new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(db), drizzlePayoutProofFrozen(db)),
  );
  documents.registerOwner(new BankStatementDocumentOwnerPolicy(drizzleBankAccountHeadLoader(db)));

  const payoutRead = new PayoutReadService(db);
  const payouts = new PayoutsService(
    db,
    audit,
    authzPort as never,
    new PayoutsCaller(),
    documents,
    new EventsService(),
    ledger,
    money,
    notify,
    numbering,
    payoutRead,
    new RoleCache(db),
    () => now,
  );
  const employeeHandler = new EmployeePayeeHandler(ledger, payoutPort, employeesService, () => now);
  payouts.registerPayeeHandler(employeeHandler);
  payouts.registerPayeeHandler(new VendorPayeeHandler(ledger));
  const batches = new PayoutBatchesService(
    db,
    audit,
    new PayoutsCaller(),
    new CompanyAccountsLookup(),
    documents,
    ledger,
    notify,
    numbering,
    payouts,
    payoutRead,
    new RoleCache(db),
    () => now,
  );

  const branch = new SalaryPayoutBranch(ledger, () => now);
  const recovery = new PayrollRecoveryHook(inputsPort, payoutPort);
  employeeHandler.setSalaryBranch(branch);
  runs.registerLifecycleHook(recovery);
  const outputs = new PayrollOutputsService(
    db,
    new PayrollOutputsCaller(),
    audit,
    documents,
    payouts,
    batches,
    employeesService,
    bankAccounts,
    () => now,
  );

  const bankStatements = new BankStatementsService(
    db,
    new BankStatementsCaller(),
    audit,
    documents,
  );
  const bankReconciliations = new BankReconciliationsService(
    db,
    new BankReconciliationsCaller(),
    audit,
    notify,
    approvals,
    new BankReconciliationReader(),
  );
  const examples = new ExampleConfigRegistry();
  examples.register(payrollComponentVersionsExampleSource);
  examples.register(payrollTablesExampleSource);
  const signoffs = new AdviserSignoffsService(db, new GlBooksCaller(), audit, examples);
  const tieOut = new PayrollTieOut(payoutPort);
  new PayrollTieOutModule(harness.tieOutRegistry, tieOut).onModuleInit();

  const approveRequest = async (requestId: string): Promise<void> => {
    for (let step = 0; step < 6; step += 1) {
      const [request] = await read((tx) =>
        tx
          .select({
            status: approvalRequests.status,
            version: approvalRequests.version,
            sodUserIds: approvalRequests.sodUserIds,
          })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, requestId)),
      );
      if (request === undefined || request.status !== 'pending') return;
      const [stepRow] = await read((tx) =>
        tx
          .select({
            userId: approvalSteps.userId,
            roleKey: approvalSteps.roleKey,
            decidedBy: approvalSteps.decidedBy,
          })
          .from(approvalSteps)
          .where(and(eq(approvalSteps.requestId, requestId), eq(approvalSteps.status, 'active')))
          .orderBy(asc(approvalSteps.seq)),
      );
      if (stepRow === undefined)
        throw new Error(`fixture: no active approval step for ${requestId}`);
      const prior = await read((tx) =>
        tx
          .select({ decidedBy: approvalSteps.decidedBy })
          .from(approvalSteps)
          .where(
            and(
              eq(approvalSteps.requestId, requestId),
              sql`${approvalSteps.decidedBy} is not null`,
            ),
          ),
      );
      const excluded = new Set([
        ...(request.sodUserIds ?? []),
        ...prior.map((row) => row.decidedBy).filter((id): id is string => id !== null),
      ]);
      const role = (stepRow.roleKey ?? 'finance') as RoleKey;
      const candidates = roleMembers.get(role) ?? [];
      const chosenId = stepRow.userId ?? candidates.find((candidate) => !excluded.has(candidate));
      if (chosenId === undefined) throw new Error(`fixture: no approver for role ${role}`);
      const chosenKey = (Object.keys(users) as FixtureUserKey[]).find(
        (key) => users[key].id === chosenId,
      );
      if (chosenKey === undefined) throw new Error(`fixture: approver ${chosenId} is unknown`);
      await asUser(chosenKey, () =>
        approvals.act(
          requestId,
          { action: 'approve', expectedVersion: request.version },
          randomUUID(),
        ),
      );
    }
    throw new Error('fixture: approval did not finish');
  };

  const lockExistingRun = async (runId: string): Promise<void> => {
    const [run] = await read((tx) =>
      tx.select().from(payrollRuns).where(eq(payrollRuns.id, runId)),
    );
    if (run === undefined) throw new Error(`fixture: run ${runId} not found`);
    if (run.status === 'draft' || run.status === 'calculated') {
      let version = run.version;
      if (run.status === 'draft') {
        await withTx(db, scope, actorOf('prep1'), (tx) => calculator.calculate(tx, scope, runId));
        const [calculated] = await read((tx) =>
          tx.select().from(payrollRuns).where(eq(payrollRuns.id, runId)),
        );
        version = calculated!.version;
      }
      await asUser('prep1', () => runs.submit(runId, { expectedVersion: version }, randomUUID()));
    }
    const [afterSubmit] = await read((tx) =>
      tx.select().from(payrollRuns).where(eq(payrollRuns.id, runId)),
    );
    if (afterSubmit?.status === 'pending_approval' && afterSubmit.approvalRequestId !== null) {
      await approveRequest(afterSubmit.approvalRequestId);
    }
  };

  const seedDisbursedAdvance = async (
    employeeId: string,
    amount: string,
    options: { recoveryHandoff?: boolean } = {},
  ): Promise<{ id: string; handoffId?: string }> => {
    return await read(async (tx) => {
      const existingCc = await tx
        .select({ id: costCenters.id })
        .from(costCenters)
        .where(scoped(scope).where(costCenters))
        .limit(1);
      let costCenterId = existingCc[0]?.id;
      if (costCenterId === undefined) {
        const [createdCc] = await tx
          .insert(costCenters)
          .values({
            ...scope,
            code: 'F32-CC',
            name: 'Payroll',
            active: true,
          })
          .returning({ id: costCenters.id });
        if (createdCc === undefined) throw new Error('fixture: cost center not created');
        costCenterId = createdCc.id;
      }
      const count = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(travelAdvances)
        .where(scoped(scope).where(travelAdvances));
      const number = `ADV-F32-${String((count[0]?.n ?? 0) + 1).padStart(4, '0')}`;
      const [advance] = await tx
        .insert(travelAdvances)
        .values({
          ...scope,
          number,
          employeeId,
          purpose: 'Payroll fixture advance',
          destination: 'Kathmandu',
          tripStart: '2026-11-01',
          tripEnd: '2026-12-01',
          currency: 'NPR',
          amount,
          fxRate: '1',
          fxRateDate: '2026-11-01',
          fxRateSource: 'NPR',
          amountNpr: amount,
          costCenterId,
          settlementDueDate: '2027-01-05',
          status: 'disbursed',
          filedBy: users.founder1.id,
          approvedAt: now,
          disbursedAt: now,
        })
        .returning({ id: travelAdvances.id });
      if (advance === undefined) throw new Error('fixture: advance not created');
      const disbursementHandoff = randomUUID();
      await tx.insert(advanceLedgerEntries).values({
        ...scope,
        advanceId: advance.id,
        entryKind: 'disbursed',
        amountNpr: amount,
        sourceType: 'expense_payment_handoff',
        sourceId: disbursementHandoff,
        entryDate: '2026-12-01',
        createdBy: users.founder1.id,
      });
      let handoffId: string | undefined;
      if (options.recoveryHandoff === true) {
        const [handoff] = await tx
          .insert(expensePaymentHandoffs)
          .values({
            ...scope,
            kind: 'advance_payroll_recovery',
            sourceType: 'travel_advance',
            sourceId: advance.id,
            employeeId,
            direction: 'collect_from_employee',
            amountNpr: amount,
            status: 'open',
          })
          .returning({ id: expensePaymentHandoffs.id });
        if (handoff === undefined) throw new Error('fixture: recovery handoff not created');
        handoffId = handoff.id;
      }
      await ledger.recordPosting(tx, scope, systemActor('f32-advance-fixture'), {
        eventType: 'finance.employee_payout.confirmed',
        sourceType: 'employee_payout',
        sourceId: randomUUID(),
        accountingDate: '2026-12-01',
        documentDate: '2026-12-01',
        documentNumber: number,
        currency: 'NPR',
        fxRate: '1',
        fxSource: null,
        fxDate: null,
        party: { kind: 'employee', id: employeeId },
        components: [
          {
            key: 'advance',
            amount,
            amountNpr: amount,
            link: { ownerType: 'company_bank_account', ownerId: payBank.id },
            dims: { employeeId },
            memo: 'Advance',
          },
        ],
      });
      return { id: advance.id, ...(handoffId === undefined ? {} : { handoffId }) };
    });
  };

  const createLockedRun = async (options: LockedRunOptions = {}): Promise<RunFixture> => {
    const period = fiscalPeriodsCreated[nextPeriod];
    nextPeriod += 1;
    if (period === undefined) throw new Error('fixture: out of fiscal periods');
    const seed = await read(async (tx) => {
      const [attendance] = await tx
        .insert(attendancePeriods)
        .values({
          ...scope,
          periodStart: period.start,
          periodEnd: period.end,
          bsYear: 2083,
          bsMonth: periodDefs.find((d) => d.name === period.name)!.bsMonth,
          status: 'locked',
          lockedAt: now,
          lockedBy: users.founder1.id,
        })
        .returning({ id: attendancePeriods.id });
      if (attendance === undefined) throw new Error('fixture: attendance period not created');
      const [register] = await tx
        .insert(payrollInputRegisters)
        .values({
          ...scope,
          periodId: attendance.id,
          versionNo: 1,
          status: 'draft',
          builtBy: users.founder1.id,
        })
        .returning({ id: payrollInputRegisters.id });
      if (register === undefined) throw new Error('fixture: register not created');
      return { attendancePeriodId: attendance.id, registerId: register.id };
    });
    let advance: RunFixture['advance'];
    if (options.withRecovery === true) {
      const seededAdvance = await seedDisbursedAdvance(employeeIds.E1, '4000.00', {
        recoveryHandoff: true,
      });
      if (seededAdvance.handoffId === undefined) throw new Error('fixture: no recovery handoff');
      advance = { id: seededAdvance.id, handoffId: seededAdvance.handoffId, amount: '4000.00' };
    }
    const included =
      options.noBankFor === true
        ? [employeeIds.E1, employeeIds.E2, employeeIds.E3]
        : [employeeIds.E1, employeeIds.E2];
    await read(async (tx) => {
      const lines = included.map((employeeId) => ({
        ...scope,
        registerId: seed.registerId,
        employeeId,
        kind: 'period_days',
        quantity: '30.00',
        unit: 'days' as const,
        amountNpr: null,
        sourceType: 'attendance_period',
        sourceId: null,
        sourceSnapshot: {},
        note: null,
      }));
      if (advance !== undefined) {
        lines.push({
          ...scope,
          registerId: seed.registerId,
          employeeId: employeeIds.E1,
          kind: 'advance_recovery',
          quantity: null as never,
          unit: 'npr' as const,
          amountNpr: '4000.00',
          sourceType: 'expense_payment_handoff',
          sourceId: advance.handoffId,
          sourceSnapshot: { advanceId: advance.id },
          note: null,
        } as never);
      }
      await tx.insert(payrollInputLines).values(lines as never);
      await tx
        .update(payrollInputRegisters)
        .set({
          status: 'locked',
          lockedAt: now,
          lockedBy: users.founder1.id,
          sourceDigest: `digest-${period.name}`,
        })
        .where(
          scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, seed.registerId)),
        );
    });
    const created = await asUser('prep1', () =>
      runs.create(
        {
          fiscalPeriodId: period.id,
          kind: 'regular',
          isTrial: options.isTrial === true,
        } satisfies CreatePayrollRunBody,
        randomUUID(),
      ),
    );
    const runId = created.id;
    if (options.calculatedOnly === true) {
      await withTx(db, scope, actorOf('prep1'), (tx) => calculator.calculate(tx, scope, runId));
    } else {
      await lockExistingRun(runId);
    }
    return {
      runId,
      periodId: period.id,
      periodName: period.name,
      startDate: period.start,
      endDate: period.end,
      registerId: seed.registerId,
      attendancePeriodId: seed.attendancePeriodId,
      employeeIds: {
        E1: employeeIds.E1,
        E2: employeeIds.E2,
        ...(options.noBankFor === true ? { E3: employeeIds.E3 } : {}),
      },
      ...(advance === undefined ? {} : { advance }),
    };
  };

  const markVersionClean = async (documentId: string, versionId?: string): Promise<void> => {
    await read(async (tx) => {
      await tx
        .update(documentVersions)
        .set({ status: 'clean', scannedAt: new Date() })
        .where(
          and(
            scoped(scope).where(documentVersions, eq(documentVersions.documentId, documentId)),
            ...(versionId === undefined ? [] : [eq(documentVersions.id, versionId)]),
          ),
        );
    });
  };

  const setSetting = async (
    key: 'expense.advance.write_off_enabled',
    value: boolean,
  ): Promise<void> => {
    await asUser('founder1', () =>
      withTx(db, scope, currentInfo().actor, (tx) => settings.set(tx, key, value)),
    );
  };

  const setVersionsExample = async (ids: readonly string[], isExample: boolean): Promise<void> => {
    await read(async (tx) => {
      await tx
        .update(payrollComponentVersions)
        .set({ isExample })
        .where(
          scoped(scope).where(
            payrollComponentVersions,
            inArray(payrollComponentVersions.id, [...ids]),
          ),
        );
    });
  };

  const createAdviserSignoffDocument = async (): Promise<string> => {
    return await read(async (tx) => {
      const [document] = await tx
        .insert(documentsTable)
        .values({
          ...scope,
          ownerType: 'adviser_signoff',
          ownerId: scope.organizationId,
          createdBy: users.founder1.id,
        })
        .returning({ id: documentsTable.id });
      if (document === undefined) throw new Error('fixture: signoff document not created');
      await tx.insert(documentVersions).values({
        ...scope,
        documentId: document.id,
        version: 1,
        filename: 'signoff.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
        storageKey: `${scope.tenantId}/${document.id}/signoff.pdf`,
        status: 'clean',
        scannedAt: now,
      });
      return document.id;
    });
  };

  const readDocumentText = async (documentId: string): Promise<string> => {
    const [row] = await read((tx) =>
      tx
        .select({ storageKey: documentVersions.storageKey })
        .from(documentVersions)
        .where(scoped(scope).where(documentVersions, eq(documentVersions.documentId, documentId)))
        .orderBy(desc(documentVersions.version))
        .limit(1),
    );
    if (row === undefined) throw new Error(`fixture: no version of document ${documentId}`);
    const stream = await storage.openClean(row.storageKey);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks).toString('utf8');
  };

  const uploadProof: PayrollOutputsFixture['uploadProof'] = async (
    runId,
    name = 'bank-confirmation.pdf',
  ) => {
    const created = await asUser('prep1', () =>
      outputs.createProofFile(runId, {
        filename: name,
        declaredMime: 'application/pdf',
        sizeBytes: DEFAULT_PROOF_BYTES.length,
      }),
    );
    const version = await asUser('prep1', () =>
      outputs.receiveProofFile(
        runId,
        created.documentId,
        created.versionId,
        Readable.from(DEFAULT_PROOF_BYTES),
        DEFAULT_PROOF_BYTES.length,
      ),
    );
    await markVersionClean(created.documentId, version.id);
    return created;
  };

  const payRun: PayrollOutputsFixture['payRun'] = async (run, options = {}) => {
    const [runRow] = await read((tx) =>
      tx.select().from(payrollRuns).where(eq(payrollRuns.id, run.runId)),
    );
    const batch = await asUser('prep1', () =>
      outputs.createPayoutBatch(
        run.runId,
        { expectedVersion: runRow!.version, fromBankAccountId: payBank.id, paidOn: run.endDate },
        randomUUID(),
      ),
    );
    const proof = await uploadProof(run.runId);
    await asUser('prep1', () =>
      outputs.linkProof(run.runId, { documentId: proof.documentId }, randomUUID()),
    );
    const exported = await asUser('founder1', () =>
      batches.export(batch.id, { expectedVersion: batch.version }, randomUUID()),
    );
    const prefix = options.referencePrefix ?? 'PAY';
    const confirmed = await asUser('conf1', () =>
      batches.confirm(
        batch.id,
        {
          expectedVersion: exported.version,
          results: batch.payouts.map((payout, index) => ({
            payoutId: payout.id,
            outcome: 'paid' as const,
            bankReference: `${prefix}-${String(index + 1).padStart(3, '0')}`,
          })),
        },
        randomUUID(),
      ),
    );
    return { batch, proofDocumentId: proof.documentId, exported, confirmed };
  };

  const close = async (): Promise<void> => {
    await harness.stop();
    await rm(storageRoot, { recursive: true, force: true });
  };

  return {
    harness,
    db,
    appPool: harness.appPool,
    world,
    scope,
    idpOrgId,
    today,
    now,
    users,
    employees: employeeIds,
    components: seeded,
    banks: { pay: payBank.id, ops: opsBank.id, usdPay: usdPayBank.id },
    vendorPayout,
    audit,
    ledger,
    documents,
    advances,
    payouts,
    batches,
    outputs,
    runs,
    bankStatements,
    bankReconciliations,
    signoffs,
    asUser,
    read,
    withTxAs: (key, fn) => withTx(db, scope, actorOf(key), fn),
    createLockedRun,
    approveRequest,
    lockExistingRun,
    uploadProof,
    payRun,
    seedDisbursedAdvance,
    markVersionClean,
    setSetting,
    setVersionsExample,
    createAdviserSignoffDocument,
    readDocumentText,
    close,
  };
}
