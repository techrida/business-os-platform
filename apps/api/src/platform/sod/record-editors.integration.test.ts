// RecordEditors on a real Postgres (Testcontainers, needs Docker): migrations as bos_owner, writes as bos_app inside
// withTx, so the tenant policy, the audit trigger and the CHECKs of 0920 all run. Reads of the table and of the audit
// log go through the owner pool.
// Run: pnpm --filter @bos/api exec vitest run src/platform/sod/record-editors.integration.test.ts
import { randomUUID } from 'node:crypto';

import { createStaffUser, users } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../modules/quotations/drafting/quotation.fixture';
import type { DbTransaction } from '../db/db.module';
import { systemActor, withTx, type TxScope } from '../db/tx';
import { RecordEditors } from './record-editors';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let u1: string;
let u2: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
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
  u1 = f.ownerUserId;
  u2 = (
    await createStaffUser(appPool, { ...scopeA, idpOrgId: owner!.idpOrgId, roleKeys: ['sales'] })
  ).userId;
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

const inScope = <T>(scope: TxScope, fn: (tx: DbTransaction) => Promise<T>) =>
  withTx(db, scope, systemActor('test'), fn);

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

describe('RecordEditors', () => {
  it('R1 note writes one row per person and version, and counts repeats', async () => {
    const v = randomUUID();
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v, u1));
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v, u1));
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v, u2));

    const { rows } = await ownerPool.query<{
      user_id: string;
      edit_count: number;
      times_ok: boolean;
    }>(
      `SELECT user_id, edit_count, last_edit_at >= first_edit_at AS times_ok
         FROM app.record_editors WHERE subject_id = $1`,
      [v],
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.user_id === u1)).toEqual({
      user_id: u1,
      edit_count: 2,
      times_ok: true,
    });
    expect(rows.find((r) => r.user_id === u2)).toEqual({
      user_id: u2,
      edit_count: 1,
      times_ok: true,
    });
  });

  it('R2 only the first note of a person writes the audit event', async () => {
    const v = randomUUID();
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v, u1));
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v, u1));
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v, u2));

    const { rows } = await ownerPool.query<{ count: string }>(
      `SELECT count(*) FROM audit.audit_events
        WHERE action = 'record_editor.recorded' AND after->>'subjectId' = $1`,
      [v],
    );
    expect(Number(rows[0]!.count)).toBe(2);
  });

  it("R3 userIds lists the editors of one subject in the caller's entity only", async () => {
    const v = randomUUID();
    const v2 = randomUUID();
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v, u1));
    await inScope(scopeA, (tx) => RecordEditors.note(tx, scopeA, 'quotation_version', v2, u2));
    await inScope(scopeB, (tx) => RecordEditors.note(tx, scopeB, 'quotation_version', v, u2));

    expect(
      await inScope(scopeA, (tx) => RecordEditors.userIds(tx, scopeA, 'quotation_version', v)),
    ).toEqual([u1]);
    expect(
      await inScope(scopeA, (tx) => RecordEditors.userIds(tx, scopeA, 'contract_version', v)),
    ).toEqual([]);
  });

  it('R4 the database refuses another subject type', async () => {
    const error = await inScope(scopeA, (tx) =>
      tx.execute(
        sql`INSERT INTO app.record_editors (tenant_id, organization_id, subject_type, subject_id, user_id)
            VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'invoice', gen_random_uuid(), ${f.ownerUserId})`,
      ),
    ).then(
      () => null,
      (e: unknown) => e,
    );
    expect(pgErrorOf(error)).toEqual({
      code: '23514',
      constraint: 'record_editors_subject_type_check',
    });
  });
});
