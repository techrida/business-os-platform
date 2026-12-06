// Integration test of the job title copy (P7 unit H03, tests J1 to J3): syncJobTitle, the people.daily step and
// the position-row service on a real Postgres. Faked: the caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/structure/job-title.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { kathmanduDateString } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';

import { employeeJobTitleStep } from '../employees.daily';
import { syncJobTitle } from './job-title';
import {
  addDays,
  addDepartment,
  addEmployee,
  addPosition,
  addPositionRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  exec,
  fakeCaller,
  HR_GRANTS,
  type StructureWorld,
} from './test/harness';
import { systemActor, withTx } from '../../../platform/db/tx';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const today = () => kathmanduDateString(new Date());

async function jobTitleOf(userId: string): Promise<string | null> {
  const { rows } = await w.ownerPool.query<{ job_title: string | null }>(
    `SELECT job_title FROM app.user_entities WHERE user_id = $1 AND organization_id = $2`,
    [userId, w.scope.organizationId],
  );
  return rows[0]?.job_title ?? null;
}

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('job title', () => {
  it('J1 a primary position starting today sets the job title at once', async () => {
    const positionId = await addPosition(w, await addDepartment(w, 'Sites'), 'Site engineer');
    const e = await addEmployee(w, { withLogin: true });
    await buildServices(w, fakeCaller(w, HR_GRANTS)).positionRows.add(
      e.employeeId,
      { positionId, effectiveFrom: today(), isPrimary: true },
      randomUUID(),
    );
    expect(await jobTitleOf(e.userId!)).toBe('Site engineer');
  });

  it('J2 a future primary position leaves the title until the daily step runs on its day', async () => {
    const positionId = await addPosition(w, await addDepartment(w, 'Quality'), 'QA inspector');
    const e = await addEmployee(w, { withLogin: true });
    const tomorrow = addDays(today(), 1);
    await buildServices(w, fakeCaller(w, HR_GRANTS)).positionRows.add(
      e.employeeId,
      { positionId, effectiveFrom: tomorrow, isPrimary: true },
      randomUUID(),
    );
    expect(await jobTitleOf(e.userId!)).toBeNull();
    const written = await withTx(w.db, w.scope, systemActor('test'), (tx) =>
      employeeJobTitleStep().run(tx, w.scope, tomorrow),
    );
    expect(written).toBe(1);
    expect(await jobTitleOf(e.userId!)).toBe('QA inspector');
  });

  it('J3 an employee with no position keeps a hand-set title', async () => {
    const e = await addEmployee(w, { withLogin: true });
    await exec(
      w,
      sql`UPDATE app.user_entities SET job_title = 'Founder'
           WHERE user_id = ${e.userId} AND organization_id = ${w.scope.organizationId}`,
    );
    const written = await withTx(w.db, w.scope, systemActor('test'), (tx) =>
      syncJobTitle(tx, w.scope, e.employeeId, today()),
    );
    expect(written).toBe(0);
    expect(await jobTitleOf(e.userId!)).toBe('Founder');
  });

  it("J4 an exited record never overwrites the rehired record's title", async () => {
    const dept = await addDepartment(w, 'Rehire');
    const e = await addEmployee(w, { withLogin: true });
    const oldPosition = await addPosition(w, dept, 'Old title');
    const tomorrow = addDays(today(), 1);
    await addPositionRow(w, e.employeeId, oldPosition, tomorrow);
    await exec(
      w,
      sql`UPDATE app.employees SET status = 'exited', exit_date = '2026-01-31', exit_reason = 'Resigned'
           WHERE id = ${e.employeeId}`,
    );
    await addEmployee(w, { userId: e.userId! });
    await exec(
      w,
      sql`UPDATE app.user_entities SET job_title = 'New title'
           WHERE user_id = ${e.userId} AND organization_id = ${w.scope.organizationId}`,
    );
    const written = await withTx(w.db, w.scope, systemActor('test'), (tx) =>
      employeeJobTitleStep().run(tx, w.scope, tomorrow),
    );
    expect(written).toBe(0);
    expect(await jobTitleOf(e.userId!)).toBe('New title');
  });
});
