// Integration tests of bank statement import (P7 unit F18) on a real Postgres with tenant RLS. Real: every
// migration, queries as bos_app, BankStatementsModule, DocumentsService (temp disk storage, scan job faked so a version
// stays quarantined until the test marks it clean or infected), AuditService, withTx and the audit triggers. Faked:
// BankStatementsCaller (switchable principal), authz.assert (real can() on the current principal) and the scan queue.
// Run: pnpm --filter @bos/api exec vitest run src/modules/bank/statements/bank-statements.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BankImportProfileDtoSchema,
  BankStatementDetailDtoSchema,
  BankStatementDtoSchema,
  DEFAULT_ROLE_PERMISSIONS,
  type BankStatementListQuery,
  type ImportBankStatementBody,
  type Permission,
  type SaveBankImportProfileBody,
  type Scope,
} from '@bos/contracts';
import {
  companyBankAccounts,
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
  documentVersions,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import {
  ForbiddenException,
  type INestApplicationContext,
  type DynamicModule,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import { can, type ResourceRef } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, tenantScopedPool, type Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { DocumentsModule } from '../../../platform/documents/documents.module';
import { SignedLinks, type LinkStore } from '../../../platform/documents/signed-link';
import { DiskStorageAdapter } from '../../../platform/documents/storage.adapter';
import {
  bindIdentity,
  bindPrincipal,
  currentPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { BANK_STATEMENT_OWNER_TYPE } from './bank-statement.constants';
import { BankStatementsCaller } from './bank-statements.caller';
import { BankStatementsService } from './bank-statements.service';
import { BankStatementsModule } from './bank-statements.module';
import { readStatementBody } from './statement-body';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SECRET = 'an-integration-test-secret-of-32-plus-chars';

class MemoryStore implements LinkStore {
  claim(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

const STMT1 = [
  'Date,Description,Money out,Money in,Balance',
  '01/11/2026,Opening deposit,0.00,1000.00,1000.00',
  '03/11/2026,ATM withdrawal,100.00,0.00,900.00',
  '03/11/2026,ATM withdrawal,100.00,0.00,800.00',
  '04/11/2026,Groceries,250.00,0.00,550.00',
  '05/11/2026,Interest,0.00,25.00,575.00',
].join('\n');

const STMT2 = [
  'Date,Description,Money out,Money in,Balance',
  '04/11/2026,Groceries,250.00,0.00,550.00',
  '05/11/2026,Interest,0.00,25.00,575.00',
  '06/11/2026,Rent,300.00,0.00,275.00',
  '07/11/2026,Deposit,0.00,500.00,775.00',
  '08/11/2026,Utilities,100.00,0.00,675.00',
].join('\n');

const PROFILE_A: SaveBankImportProfileBody = {
  columnMap: { txnDate: 0, description: 1, debit: 2, credit: 3, balance: 4 },
  dateFormat: 'DD/MM/YYYY',
  amountStyle: 'two_columns',
  headerRows: 1,
};

const PROFILE_NO_BALANCE: SaveBankImportProfileBody = {
  columnMap: { txnDate: 0, description: 1, debit: 2, credit: 3 },
  dateFormat: 'DD/MM/YYYY',
  amountStyle: 'two_columns',
  headerRows: 1,
};

const SALARY_FILE = [
  'Date,Description,Money out,Money in',
  '01/11/2026,SALARY RAM BAHADUR,85000.00,0.00',
].join('\n');

let testDb: TestDatabase;
let rawAppPool: Pool;
let ownerPool: Pool;
let db: Db;
let documentsService: DocumentsService;
let service: BankStatementsService;
let moduleRef: INestApplicationContext;
let storageRoot: string;

const current: { scope: TxScope; actor: Actor; principal: Principal | undefined } = {
  scope: { tenantId: '', organizationId: '' },
  actor: { kind: 'user', id: '', correlationId: 'test' },
  principal: undefined,
};
const caller = {
  current: () => ({
    scope: current.scope,
    actor: current.actor,
    principal: current.principal,
  }),
};
const scanQueue = { add: vi.fn().mockResolvedValue({}) };
const authzPort = {
  assert(action: Permission, ref?: ResourceRef): void {
    const p = currentPrincipal();
    if (p === undefined)
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    const decision = can(p, action, ref);
    if (!decision.allowed)
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: decision.reason,
      });
  },
};

function principalFor(
  base: { scope: TxScope; idpOrgId: string },
  userId: string,
  extras: Permission[] = [],
): Principal {
  const grants = new Map<Permission, Scope>();
  for (const [permission, scope] of Object.entries(DEFAULT_ROLE_PERMISSIONS.accountant)) {
    if (scope !== undefined) grants.set(permission as Permission, scope);
  }
  for (const permission of extras) grants.set(permission, 'all');
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    tenantId: base.scope.tenantId,
    organizationId: base.scope.organizationId,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: base.idpOrgId,
    roles: ['accountant'],
    departmentId: null,
    status: 'active',
    grants,
  };
}

interface World {
  scope: TxScope;
  idpOrgId: string;
  accountant: Principal;
  payroller: Principal;
  bankA: string;
  bankPAY: string;
  bankB: string;
}

function use(w: World, who: Principal): void {
  current.scope = w.scope;
  current.actor = {
    kind: 'user',
    id: who.userId,
    correlationId: `test-${randomUUID()}`,
  };
  current.principal = who;
}

function asRequest<T>(w: World, who: Principal, fn: () => Promise<T>): Promise<T> {
  use(w, who);
  return runWithRequestStore(`corr-${randomUUID()}`, () => {
    bindIdentity({
      tenantId: w.scope.tenantId,
      organizationId: w.scope.organizationId,
      orgKind: who.orgKind,
      partyId: who.partyId,
      idpOrgId: who.idpOrgId,
      userId: who.zitadelUserId,
      roles: who.roles,
      departmentId: who.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(who);
    return fn();
  });
}

async function world(): Promise<World> {
  const tenant = await createTenantWithEntity(rawAppPool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const base = { scope, idpOrgId: tenant.idpOrgId };
  const accountantId = (
    await createStaffUser(rawAppPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['accountant'],
    })
  ).userId;
  const payrollerId = (
    await createStaffUser(rawAppPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['accountant'],
    })
  ).userId;
  const bankA = (
    await createCompanyBankAccount(rawAppPool, { ...scope, name: 'Operating', last4: 'F181' })
  ).id;
  const bankPAY = (
    await createCompanyBankAccount(rawAppPool, { ...scope, name: 'Payroll', last4: 'F182' })
  ).id;
  const bankB = (
    await createCompanyBankAccount(rawAppPool, { ...scope, name: 'No profile', last4: 'F183' })
  ).id;
  await withTx(db, scope, systemActor('test-mark-payroll'), async (tx) => {
    await tx
      .update(companyBankAccounts)
      .set({ isPayrollAccount: true })
      .where(
        and(
          eq(companyBankAccounts.tenantId, scope.tenantId),
          eq(companyBankAccounts.organizationId, scope.organizationId),
          eq(companyBankAccounts.id, bankPAY),
        ),
      );
  });
  return {
    scope,
    idpOrgId: tenant.idpOrgId,
    accountant: principalFor(base, accountantId),
    payroller: principalFor(base, payrollerId, ['payroll.payout.read']),
    bankA,
    bankPAY,
    bankB,
  };
}

async function saveProfile(
  w: World,
  who: Principal,
  accountId: string,
  body: SaveBankImportProfileBody = PROFILE_A,
  key: string = randomUUID(),
) {
  return asRequest(w, who, () => service.saveProfile(accountId, body, key));
}

function preview(w: World, who: Principal, accountId: string, filename: string, csv: string) {
  return asRequest(w, who, () => service.preview(accountId, filename, csv));
}

function importStatement(
  w: World,
  who: Principal,
  id: string,
  body: ImportBankStatementBody,
  key: string = randomUUID(),
) {
  return asRequest(w, who, () => service.import(id, body, key));
}

function discardStatement(
  w: World,
  who: Principal,
  id: string,
  expectedVersion: number,
  key: string = randomUUID(),
) {
  return asRequest(w, who, () => service.discard(id, { expectedVersion }, key));
}

function getStatement(w: World, who: Principal, id: string) {
  return asRequest(w, who, () => service.get(id));
}

function listStatements(w: World, who: Principal, query: Partial<BankStatementListQuery> = {}) {
  return asRequest(w, who, () =>
    service.list({ limit: 25, offset: 0, ...query } as BankStatementListQuery),
  );
}

async function markVersion(
  w: World,
  documentId: string,
  status: 'clean' | 'infected' | 'quarantined',
): Promise<void> {
  await withTx(db, w.scope, systemActor('test-scan'), async (tx) => {
    await tx
      .update(documentVersions)
      .set({
        status,
        scannedAt: status === 'clean' || status === 'infected' ? new Date() : null,
      })
      .where(
        and(
          eq(documentVersions.tenantId, w.scope.tenantId),
          eq(documentVersions.documentId, documentId),
        ),
      );
  });
}

async function countDocuments(w: World, ownerId: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.documents
      WHERE tenant_id = $1 AND owner_type = $2 AND owner_id = $3`,
    [w.scope.tenantId, BANK_STATEMENT_OWNER_TYPE, ownerId],
  );
  return rows[0]?.n ?? 0;
}

async function countStatements(w: World, accountId: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app.bank_statements
      WHERE tenant_id = $1 AND bank_account_id = $2`,
    [w.scope.tenantId, accountId],
  );
  return rows[0]?.n ?? 0;
}

async function linesOf(w: World, accountId: string) {
  const { rows } = await ownerPool.query<{
    line_no: number;
    txn_date: string;
    description: string;
    debit: string;
    credit: string;
    balance: string | null;
    dedupe_hash: string;
  }>(
    `SELECT line_no, txn_date::text, description, debit::text, credit::text, balance::text, dedupe_hash
       FROM app.bank_statement_lines
      WHERE tenant_id = $1 AND bank_account_id = $2
      ORDER BY line_no`,
    [w.scope.tenantId, accountId],
  );
  return rows;
}

async function auditFor(
  w: World,
  action: string,
): Promise<
  {
    entity_type: string;
    entity_id: string;
    after: Record<string, unknown> | null;
    meta: unknown;
  }[]
> {
  const { rows } = await ownerPool.query<{
    entity_type: string;
    entity_id: string;
    after: Record<string, unknown> | null;
    meta: unknown;
  }>(
    `SELECT entity_type, entity_id, after, meta FROM audit.audit_events
      WHERE tenant_id = $1 AND action = $2 ORDER BY occurred_at, id`,
    [w.scope.tenantId, action],
  );
  return rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  rawAppPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: tenantScopedPool(rawAppPool) });
  storageRoot = await mkdtemp(join(tmpdir(), 'bos-bank-statement-it-'));
  const storage = new DiskStorageAdapter(storageRoot);
  documentsService = new DocumentsService(
    db,
    storage,
    new SignedLinks(SECRET, new MemoryStore()),
    scanQueue as unknown as Queue,
    authzPort,
    new AuditService(db),
  );

  class TestDbModule {}
  const testDbModule: DynamicModule = {
    module: TestDbModule,
    global: true,
    providers: [{ provide: DB, useValue: db }],
    exports: [DB],
  };
  class TestDocumentsModule {}
  const testDocumentsModule: DynamicModule = {
    module: TestDocumentsModule,
    providers: [{ provide: DocumentsService, useValue: documentsService }],
    exports: [DocumentsService],
  };

  const testingModule = await Test.createTestingModule({
    imports: [testDbModule, BankStatementsModule],
  })
    .overrideModule(DocumentsModule)
    .useModule(testDocumentsModule)
    .overrideProvider(BankStatementsCaller)
    .useValue(caller)
    .compile();
  await testingModule.init();
  moduleRef = testingModule;
  service = testingModule.get(BankStatementsService);
}, 180_000);

afterAll(async () => {
  await moduleRef?.close();
  await rawAppPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
  if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
});

describe('profiles and previews', () => {
  it('I1 saves the column profile once and previews a file with every line New', async () => {
    const w = await world();
    const first = await saveProfile(w, w.accountant, w.bankA, PROFILE_A);
    expect(BankImportProfileDtoSchema.parse(first)).toMatchObject({
      bankAccountId: w.bankA,
      columnMap: PROFILE_A.columnMap,
      dateFormat: 'DD/MM/YYYY',
      amountStyle: 'two_columns',
      headerRows: 1,
      version: 1,
    });
    const second = await saveProfile(w, w.accountant, w.bankA, PROFILE_A);
    expect(BankImportProfileDtoSchema.parse(second).version).toBe(2);

    const detail = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    expect(detail).toMatchObject({
      bankAccountId: w.bankA,
      status: 'previewed',
      fileName: 'stmt1.csv',
      rowCount: 5,
      duplicateCount: 0,
      errorCount: 0,
      fromDate: '2026-11-01',
      toDate: '2026-11-05',
      openingBalance: '0.00',
      closingBalance: '575.00',
    });
    expect(detail.rows).toHaveLength(5);
    expect(detail.rows.every((row) => row.status === 'new')).toBe(true);

    const document = await ownerPool.query<{ owner_type: string; owner_id: string }>(
      'SELECT owner_type, owner_id FROM app.documents WHERE id = $1',
      [detail.documentId],
    );
    expect(document.rows[0]).toEqual({
      owner_type: BANK_STATEMENT_OWNER_TYPE,
      owner_id: w.bankA,
    });

    const saved = await auditFor(w, 'bank.import_profile.saved');
    expect(saved).toHaveLength(2);
    expect(saved[saved.length - 1]?.after).toEqual({
      bankAccountId: w.bankA,
      dateFormat: 'DD/MM/YYYY',
      amountStyle: 'two_columns',
      headerRows: 1,
    });

    const previewed = await auditFor(w, 'bank.statement.previewed');
    expect(previewed).toHaveLength(1);
    expect(previewed[0]).toMatchObject({
      entity_type: 'bank_statements',
      entity_id: detail.id,
      after: {
        status: 'previewed',
        bankAccountId: w.bankA,
        rowCount: 5,
        duplicateCount: 0,
        errorCount: 0,
      },
    });
    expect(JSON.stringify(previewed[0]?.after)).not.toContain('description');
    expect(JSON.stringify(previewed[0]?.after)).not.toContain('Opening deposit');
  });

  it('I2 neutralises a formula-like description and marks bad lines Error', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankA, PROFILE_NO_BALANCE);
    const csv = [
      'Date,Description,Money out,Money in',
      '01/11/2026,"=HYPERLINK(""x"")",100.00,0.00',
      '31/02/2026,Bad date,100.00,0.00',
    ].join('\n');
    const detail = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'formula.csv', csv),
    );
    expect(detail.rows[0]).toMatchObject({
      status: 'new',
      description: `'=HYPERLINK("x")`,
    });
    expect(detail.rows[1]).toMatchObject({
      status: 'error',
      errors: ['Line 3: the date is not DD/MM/YYYY'],
    });
    expect(detail.errorCount).toBe(1);
  });

  it('I6 refuses a preview without a profile', async () => {
    const w = await world();
    expect(await countDocuments(w, w.bankB)).toBe(0);
    expect(await countStatements(w, w.bankB)).toBe(0);
    let refused: unknown;
    try {
      await preview(w, w.accountant, w.bankB, 'stmt1.csv', STMT1);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 409,
      response: {
        code: 'STATEMENT_PROFILE_MISSING',
        message: 'Set up the statement columns of this bank account first',
      },
    });
    expect(await countDocuments(w, w.bankB)).toBe(0);
    expect(await countStatements(w, w.bankB)).toBe(0);
  });
});

describe('import and duplicates', () => {
  it('I4 imports the new lines; the same file again imports nothing new', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankA, PROFILE_A);
    const first = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    await markVersion(w, first.documentId, 'clean');

    const imported = BankStatementDetailDtoSchema.parse(
      await importStatement(w, w.accountant, first.id, { expectedVersion: 1 }),
    );
    expect(imported).toMatchObject({
      status: 'imported',
      rowCount: 5,
      duplicateCount: 0,
      errorCount: 0,
      importedBy: w.accountant.userId,
      version: 2,
      rows: [],
    });
    expect(imported.importedAt).not.toBeNull();
    expect(imported.lines).toHaveLength(5);
    expect(imported.lines.every((line) => line.matchState === 'unmatched')).toBe(true);

    const stored = await linesOf(w, w.bankA);
    expect(stored).toHaveLength(5);
    const atm = stored.filter((line) => line.description === 'ATM withdrawal');
    expect(atm).toHaveLength(2);
    expect(new Set(atm.map((line) => line.dedupe_hash)).size).toBe(2);

    const again = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    expect(again.rows).toHaveLength(5);
    expect(again.rows.every((row) => row.status === 'duplicate')).toBe(true);
    expect(again.duplicateCount).toBe(5);
    await markVersion(w, again.documentId, 'clean');

    const empty = BankStatementDetailDtoSchema.parse(
      await importStatement(w, w.accountant, again.id, { expectedVersion: 1 }),
    );
    expect(empty).toMatchObject({
      status: 'imported',
      rowCount: 5,
      duplicateCount: 5,
      rows: [],
    });
    expect(empty.lines).toEqual([]);
    expect(await linesOf(w, w.bankA)).toHaveLength(5);
  });

  it('I5 an overlapping file skips what was imported', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankA, PROFILE_A);
    const first = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    await markVersion(w, first.documentId, 'clean');
    await importStatement(w, w.accountant, first.id, { expectedVersion: 1 });

    const overlapping = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt2.csv', STMT2),
    );
    expect(overlapping.rows.map((row) => row.status)).toEqual([
      'duplicate',
      'duplicate',
      'new',
      'new',
      'new',
    ]);
    expect(overlapping.duplicateCount).toBe(2);
    await markVersion(w, overlapping.documentId, 'clean');

    const imported = BankStatementDetailDtoSchema.parse(
      await importStatement(w, w.accountant, overlapping.id, { expectedVersion: 1 }),
    );
    expect(imported.status).toBe('imported');
    expect(imported.lines).toHaveLength(3);
    expect(imported.lines.map((line) => line.description)).toEqual([
      'Rent',
      'Deposit',
      'Utilities',
    ]);
    expect(await linesOf(w, w.bankA)).toHaveLength(8);
  });

  it('I7 refuses an import with error rows, a balance gap, a stale version, and after discard', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankA, PROFILE_A);

    const errorRowsFile = [
      'Date,Description,Money out,Money in,Balance',
      '01/11/2026,Valid,100.00,0.00,900.00',
      '31/02/2026,Bad,100.00,0.00,800.00',
    ].join('\n');
    const errored = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'errors.csv', errorRowsFile),
    );
    expect(errored.errorCount).toBe(1);
    await markVersion(w, errored.documentId, 'clean');
    let refused: unknown;
    try {
      await importStatement(w, w.accountant, errored.id, { expectedVersion: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 409,
      response: {
        code: 'STATEMENT_HAS_ERRORS',
        message: 'Fix the rows with errors before you import',
        details: { errorCount: 1 },
      },
    });
    const gapFile = [
      'Date,Description,Money out,Money in,Balance',
      '01/11/2026,Opening,0.00,100.00,100.00',
      '02/11/2026,Spend,20.00,0.00,80.00',
      '03/11/2026,Break,10.00,0.00,75.00',
    ].join('\n');
    const gap = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'gap.csv', gapFile),
    );
    await markVersion(w, gap.documentId, 'clean');
    refused = undefined;
    try {
      await importStatement(w, w.accountant, gap.id, { expectedVersion: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 409,
      response: {
        code: 'STATEMENT_BALANCE_MISMATCH',
        message: 'The statement balances do not add up',
        details: { line: 4 },
      },
    });

    await saveProfile(w, w.accountant, w.bankB, PROFILE_NO_BALANCE);
    const totalFile = ['Date,Description,Money out,Money in', '01/11/2026,Charge,10.00,0.00'].join(
      '\n',
    );
    const total = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankB, 'total.csv', totalFile),
    );
    await markVersion(w, total.documentId, 'clean');
    refused = undefined;
    try {
      await importStatement(w, w.accountant, total.id, {
        expectedVersion: 1,
        openingBalance: '100.00',
        closingBalance: '999.00',
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 409,
      response: {
        code: 'STATEMENT_BALANCE_MISMATCH',
        message: 'The statement balances do not add up',
        details: { expected: '999.00', actual: '90.00' },
      },
    });

    const stalePreview = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    await markVersion(w, stalePreview.documentId, 'clean');
    refused = undefined;
    try {
      await importStatement(w, w.accountant, stalePreview.id, { expectedVersion: 9 });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 409,
      response: {
        code: 'conflict',
        message: 'This statement changed since you opened it',
      },
    });

    const discardedPreview = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    const discarded = BankStatementDetailDtoSchema.parse(
      await discardStatement(w, w.accountant, discardedPreview.id, 1),
    );
    expect(discarded.status).toBe('discarded');
    refused = undefined;
    try {
      await importStatement(w, w.accountant, discarded.id, {
        expectedVersion: discarded.version,
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 409,
      response: {
        code: 'invalid_transition',
        message: 'A discarded statement cannot be imported',
      },
    });
    expect(await linesOf(w, w.bankA)).toHaveLength(0);
  });

  it('I12 discards a preview; repeating with the same key returns the same answer', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankA, PROFILE_A);
    const previewed = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    const key = randomUUID();
    const first = BankStatementDetailDtoSchema.parse(
      await discardStatement(w, w.accountant, previewed.id, 1, key),
    );
    expect(first).toMatchObject({ status: 'discarded', rows: [], version: 2 });
    const repeat = BankStatementDetailDtoSchema.parse(
      await discardStatement(w, w.accountant, previewed.id, 1, key),
    );
    expect(repeat).toEqual(first);
    const audits = await auditFor(w, 'bank.statement.discarded');
    expect(audits).toHaveLength(1);
    expect(audits[0]?.entity_id).toBe(previewed.id);
    expect(await countDocuments(w, w.bankA)).toBe(1);
  });
});

describe('refused files', () => {
  it('I3 refuses a file that is not UTF-8 or holds control characters', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankA, PROFILE_A);

    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x41]);
    const fakeRequest = {
      headers: {
        'content-type': 'text/csv',
        'content-length': String(bytes.length),
      },
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    } as unknown as Parameters<typeof readStatementBody>[0];
    let refused: unknown;
    try {
      await readStatementBody(fakeRequest);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 422,
      response: {
        code: 'STATEMENT_FILE_INVALID',
        message: 'The file is not UTF-8. Save it as "CSV UTF-8" and upload it again.',
      },
    });

    const control = [
      'Date,Description,Money out,Money in,Balance',
      '01/11/2026,ATM\u0000,100.00,0.00,900.00',
    ].join('\n');
    refused = undefined;
    try {
      await preview(w, w.accountant, w.bankA, 'control.csv', control);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 422,
      response: {
        code: 'STATEMENT_FILE_INVALID',
        message: 'The file contains control characters. Re-save it as plain CSV UTF-8.',
      },
    });
    expect(await countDocuments(w, w.bankA)).toBe(0);
    expect(await countStatements(w, w.bankA)).toBe(0);
  });

  it('I8 refuses to import a file the virus check found infected, and one still being checked', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankA, PROFILE_A);

    const infectedPreview = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    await markVersion(w, infectedPreview.documentId, 'infected');
    let refused: unknown;
    try {
      await importStatement(w, w.accountant, infectedPreview.id, { expectedVersion: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 422,
      response: {
        code: 'STATEMENT_FILE_INVALID',
        message: 'The file failed the virus check. Upload a clean copy.',
      },
    });
    expect(await linesOf(w, w.bankA)).toHaveLength(0);

    const scanningPreview = BankStatementDetailDtoSchema.parse(
      await preview(w, w.accountant, w.bankA, 'stmt1.csv', STMT1),
    );
    refused = undefined;
    try {
      await importStatement(w, w.accountant, scanningPreview.id, { expectedVersion: 1 });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 422,
      response: {
        code: 'STATEMENT_FILE_INVALID',
        message: 'The file is still being checked for viruses. Try again in a minute.',
      },
    });
    expect(await linesOf(w, w.bankA)).toHaveLength(0);
  });
});

describe('payroll account', () => {
  it('I9 an ordinary Accountant cannot see a payroll statement’s lines before or after import', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankPAY, PROFILE_NO_BALANCE);

    let refused: unknown;
    try {
      await preview(w, w.accountant, w.bankPAY, 'salary.csv', SALARY_FILE);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
    expect(await countStatements(w, w.bankPAY)).toBe(0);

    const previewed = BankStatementDetailDtoSchema.parse(
      await preview(w, w.payroller, w.bankPAY, 'salary.csv', SALARY_FILE),
    );
    expect(previewed.rows).toHaveLength(1);
    expect(previewed.rows[0]).toMatchObject({
      description: 'SALARY RAM BAHADUR',
      debit: '85000.00',
      status: 'new',
    });
    await markVersion(w, previewed.documentId, 'clean');

    await expect(getStatement(w, w.accountant, previewed.id)).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
    const visibleBefore = BankStatementDetailDtoSchema.parse(
      await getStatement(w, w.payroller, previewed.id),
    );
    expect(visibleBefore.status).toBe('previewed');
    expect(visibleBefore.rows[0]?.description).toBe('SALARY RAM BAHADUR');

    const hiddenList = await listStatements(w, w.accountant);
    expect(hiddenList.rows).toEqual([]);
    expect(hiddenList.total).toBe(0);

    const imported = BankStatementDetailDtoSchema.parse(
      await importStatement(w, w.payroller, previewed.id, { expectedVersion: 1 }),
    );
    expect(imported.status).toBe('imported');
    expect(imported.lines).toHaveLength(1);
    expect(imported.lines[0]).toMatchObject({
      description: 'SALARY RAM BAHADUR',
      debit: '85000.00',
    });

    await expect(getStatement(w, w.accountant, previewed.id)).rejects.toMatchObject({
      status: 404,
      response: { code: 'not_found' },
    });
    expect((await listStatements(w, w.accountant)).rows).toEqual([]);

    const visibleAfter = BankStatementDetailDtoSchema.parse(
      await getStatement(w, w.payroller, previewed.id),
    );
    expect(visibleAfter.lines[0]?.description).toBe('SALARY RAM BAHADUR');
    const visibleList = await listStatements(w, w.payroller);
    expect(visibleList.rows.map((row) => BankStatementDtoSchema.parse(row).id)).toEqual([
      previewed.id,
    ]);
    expect(visibleList.total).toBe(1);
  });

  it('I10 the payroll statement file is not readable without the payroll permission', async () => {
    const w = await world();
    await saveProfile(w, w.accountant, w.bankPAY, PROFILE_NO_BALANCE);
    const previewed = BankStatementDetailDtoSchema.parse(
      await preview(w, w.payroller, w.bankPAY, 'salary.csv', SALARY_FILE),
    );
    await markVersion(w, previewed.documentId, 'clean');
    expect(w.accountant.grants.get('documents.read')).toBe('all');

    let refused: unknown;
    try {
      await asRequest(w, w.accountant, () => documentsService.get(w.scope, previewed.documentId));
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ status: 404 });

    const file = await asRequest(w, w.payroller, () =>
      documentsService.get(w.scope, previewed.documentId),
    );
    expect(file.id).toBe(previewed.documentId);
    expect(file.versions[0]?.filename).toBe('salary.csv');

    const stored = await ownerPool.query<{ owner_id: string }>(
      'SELECT owner_id FROM app.documents WHERE id = $1',
      [previewed.documentId],
    );
    expect(stored.rows[0]?.owner_id).toBe(w.bankPAY);
  });
});
