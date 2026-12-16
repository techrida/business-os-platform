// Integration test of the bank statement preview expiry sweep (P7 unit F18, I11) on a real Postgres with tenant RLS.
// Real: every migration, bos_app queries, TenantRunner with bos_system for the work list, withTx and the audit
// triggers. Run: pnpm --filter @bos/api exec vitest run src/modules/bank/statements/bank-statement-expiry.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  bankStatements,
  createCompanyBankAccount,
  createStaffUser,
  createTenantWithEntity,
  documents,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { BankStatementsService } from './bank-statements.service';
import { BankStatementExpirySweeper } from './bank-statement-expiry.sweeper';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let rawAppPool: Pool;
let systemPool: Pool;
let db: Db;

interface Entity {
  scope: TxScope;
  userId: string;
  bankId: string;
  documentId: string;
}

async function newEntity(
  tenantId: string,
  organizationId: string,
  idpOrgId: string,
): Promise<Entity> {
  const scope = { tenantId, organizationId };
  const userId = (await createStaffUser(rawAppPool, { ...scope, idpOrgId })).userId;
  const bank = await createCompanyBankAccount(rawAppPool, {
    ...scope,
    name: 'Statement account',
    last4: 'F18E',
  });
  const documentId = randomUUID();
  await withTx(db, scope, systemActor('test-seed'), async (tx) => {
    await tx.insert(documents).values({
      id: documentId,
      ...scope,
      ownerType: 'bank_statement',
      ownerId: bank.id,
      createdBy: userId,
    });
  });
  return { scope, userId, bankId: bank.id, documentId };
}

async function addStatement(
  entity: Entity,
  input: { status: 'previewed' | 'imported'; createdAt: Date },
): Promise<string> {
  const previewRows = [
    {
      line: 2,
      txnDate: '2026-11-01',
      valueDate: null,
      description: 'Opening deposit',
      reference: null,
      debit: '0.00',
      credit: '100.00',
      balance: '100.00',
      dedupeHash: 'a'.repeat(64),
      status: 'new',
      errors: [],
    },
  ];
  const row = await withTx(db, entity.scope, systemActor('test-seed'), async (tx) => {
    const [inserted] = await tx
      .insert(bankStatements)
      .values({
        ...entity.scope,
        bankAccountId: entity.bankId,
        fromDate: '2026-11-01',
        toDate: '2026-11-05',
        documentId: entity.documentId,
        fileName: 'stmt.csv',
        status: input.status,
        rowCount: 1,
        duplicateCount: 0,
        rows: input.status === 'previewed' ? previewRows : [],
        createdBy: entity.userId,
        ...(input.status === 'imported'
          ? { importedBy: entity.userId, importedAt: input.createdAt }
          : {}),
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      })
      .returning({ id: bankStatements.id });
    return inserted!;
  });
  return row.id;
}

async function secondEntity(tenantId: string): Promise<string> {
  const id = randomUUID();
  await withTx(db, { tenantId, organizationId: id }, systemActor('test-entity'), async (tx) => {
    await tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${id}, ${tenantId}, ${id}, 'Second entity', ${`E-${id.slice(0, 8)}`}, 'Second entity', false)`,
    );
  });
  return id;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  rawAppPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  systemPool = new Pool({ connectionString: testDb.systemUrl, max: 2 });
  db = drizzle({ client: rawAppPool });
}, 180_000);

afterAll(async () => {
  await rawAppPool?.end();
  await systemPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('bank statement preview expiry', () => {
  it('I11 expires previews older than a day in every tenant and entity, and leaves imported ones', async () => {
    const now = new Date('2026-11-10T06:00:00Z');
    const old = new Date(now.getTime() - 25 * 60 * 60_000);
    const recent = new Date(now.getTime() - 1 * 60 * 60_000);
    const a = await createTenantWithEntity(rawAppPool);
    const b = await createTenantWithEntity(rawAppPool);
    const a2 = await secondEntity(a.tenantId);
    const a1Entity = await newEntity(a.tenantId, a.organizationId, a.idpOrgId);
    const a2Entity = await newEntity(a.tenantId, a2, a.idpOrgId);
    const b1Entity = await newEntity(b.tenantId, b.organizationId, b.idpOrgId);

    const oldA1 = await addStatement(a1Entity, { status: 'previewed', createdAt: old });
    const recentA1 = await addStatement(a1Entity, { status: 'previewed', createdAt: recent });
    const importedA1 = await addStatement(a1Entity, { status: 'imported', createdAt: old });
    const oldA2 = await addStatement(a2Entity, { status: 'previewed', createdAt: old });
    const oldB1 = await addStatement(b1Entity, { status: 'previewed', createdAt: old });

    const runner = new TenantRunner(db, drizzle({ client: systemPool }));
    const sweeper = new BankStatementExpirySweeper(runner);
    const result = await sweeper.sweep(now);
    expect(result).toEqual({ expired: 3, skipped: 0, failedTenants: 0 });

    const { rows } = await ownerPool.query<{
      id: string;
      status: string;
      rows: unknown;
      version: number;
    }>(
      `SELECT id, status, rows, version FROM app.bank_statements WHERE tenant_id = ANY($1::uuid[])`,
      [[a.tenantId, b.tenantId]],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const id of [oldA1, oldA2, oldB1]) {
      expect(byId.get(id), id).toMatchObject({ status: 'expired', rows: [], version: 2 });
    }
    const newRow = byId.get(recentA1);
    expect(newRow).toMatchObject({ status: 'previewed', version: 1 });
    expect(Array.isArray(newRow?.rows) ? newRow.rows.length : 0).toBeGreaterThan(0);
    expect(byId.get(importedA1)).toMatchObject({ status: 'imported', rows: [], version: 1 });

    const caller = {
      current: () => ({
        scope: a1Entity.scope,
        actor: systemActor('test'),
        principal: undefined,
      }),
    };
    const service = new BankStatementsService(
      db,
      caller,
      { record: vi.fn() } as never,
      {} as never,
    );
    let refused: unknown;
    try {
      await service.import(oldA1, { expectedVersion: 2 }, randomUUID());
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      status: 409,
      response: {
        code: 'STATEMENT_EXPIRED',
        message: 'This preview has expired; upload the statement again',
      },
    });
  });
});
