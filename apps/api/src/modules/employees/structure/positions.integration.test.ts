// Integration test of job positions (P7 unit H03, tests P1 to P6): PositionsService on a real Postgres.
// Real: migrations, bos_app queries, the service, idempotency and the version check. Faked: the caller.
// Run: pnpm --filter @bos/api exec vitest run src/modules/employees/structure/positions.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { PositionDtoSchema } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/node-postgres';

import {
  addDays,
  addDepartment,
  addEmployee,
  addEntity,
  addPositionRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  exec,
  fakeCaller,
  HR_GRANTS,
  type StructureWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const today = () => kathmanduDateString(new Date());
const positions = () => buildServices(w, fakeCaller(w, HR_GRANTS)).positions;

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('positions', () => {
  it('P1 creates, replays, renames and lists positions with their holders', async () => {
    const dept = await addDepartment(w, 'Civil works');
    const key = randomUUID();
    const body = { title: 'Site engineer', departmentId: dept, grade: 'G5' };
    const first = await positions().create(body, key);
    const replay = await positions().create(body, key);
    expect(replay.id).toBe(first.id);
    expect(first).toMatchObject({
      title: 'Site engineer',
      departmentName: 'Civil works',
      holders: 0,
    });

    const renamed = await positions().update(first.id, {
      expectedVersion: first.version,
      position: { title: 'Senior site engineer' },
    });
    expect(renamed).toMatchObject({ title: 'Senior site engineer', version: first.version + 1 });

    const e = await addEmployee(w);
    await addPositionRow(w, e.employeeId, first.id, addDays(today(), -3));
    const later = await addEmployee(w);
    await addPositionRow(w, later.employeeId, first.id, addDays(today(), 3));

    const page = await positions().list({ departmentId: dept, limit: 50, offset: 0 });
    expect(z.array(PositionDtoSchema).parse(page.items)).toHaveLength(1);
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ id: first.id, holders: 1 });
  });

  it('P2 refuses a duplicate active title with position_title_taken', async () => {
    const dept = await addDepartment(w, 'Electrical');
    await positions().create({ title: 'Foreman', departmentId: dept }, randomUUID());
    await expect(
      positions().create({ title: ' foreman ', departmentId: dept }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'position_title_taken' } });
  });

  it('P3 refuses a retired or missing department', async () => {
    const dept = await addDepartment(w, 'Old works');
    await exec(
      w,
      sql`UPDATE app.departments SET status = 'retired', retired_at = now() WHERE id = ${dept}`,
    );
    await expect(
      positions().create({ title: 'Driver', departmentId: dept }, randomUUID()),
    ).rejects.toMatchObject({ status: 409, response: { code: 'conflict' } });
    await expect(
      positions().create({ title: 'Driver', departmentId: randomUUID() }, randomUUID()),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('P4 retires a free position and refuses one in use', async () => {
    const dept = await addDepartment(w, 'Plumbing');
    const p = await positions().create({ title: 'Plumber', departmentId: dept }, randomUUID());
    const e = await addEmployee(w);
    const rowId = await addPositionRow(w, e.employeeId, p.id, addDays(today(), -30));
    await expect(positions().retire(p.id, p.version)).rejects.toMatchObject({
      status: 409,
      response: { code: 'position_in_use' },
    });
    await exec(
      w,
      sql`UPDATE app.employee_position_assignments SET effective_to = ${addDays(today(), -1)} WHERE id = ${rowId}`,
    );
    const retired = await positions().retire(p.id, p.version);
    expect(retired).toMatchObject({ status: 'retired', version: p.version + 1 });
  });

  it('P5 answers 409 on a stale version', async () => {
    const dept = await addDepartment(w, 'Masonry');
    const p = await positions().create({ title: 'Mason', departmentId: dept }, randomUUID());
    await expect(
      positions().update(p.id, { expectedVersion: 99, position: { grade: 'G2' } }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("P6 keeps another entity's positions out", async () => {
    const other = await addEntity(w);
    const otherDept = await addDepartment(other, 'Branch works');
    const foreign = await buildServices(other, fakeCaller(other, HR_GRANTS)).positions.create(
      { title: 'Branch lead', departmentId: otherDept },
      randomUUID(),
    );
    await expect(
      positions().update(foreign.id, { expectedVersion: 1, position: { grade: 'G1' } }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(positions().retire(foreign.id, 1)).rejects.toMatchObject({ status: 404 });
    const page = await positions().list({ limit: 200, offset: 0 });
    expect(page.items.map((p) => p.id)).not.toContain(foreign.id);
  });
});
