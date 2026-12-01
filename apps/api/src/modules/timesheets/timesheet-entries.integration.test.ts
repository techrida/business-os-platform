// Integration tests of recording time (US-210, D-P5-03) on a real Postgres. Setup in test/harness.ts.
// Run: pnpm --filter @bos/api exec vitest run src/modules/timesheets/timesheet-entries.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  bodyOf,
  entryBody,
  entryRow,
  httpErrorOf,
  newProject,
  setUp,
  submittedEntry,
  type Harness,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const connect = (url: string) => {
  const pool = new Pool({ connectionString: url, max: 8 });
  return { pool, db: drizzle({ client: pool }), end: () => pool.end() };
};

let h: Harness;
let project: string;

beforeAll(async () => {
  h = await setUp(connect);
  project = await newProject(h, { pm: h.U.pm, members: [h.U.emp, h.U.emp2], status: 'active' });
});

afterAll(async () => {
  await h?.done();
});

describe('logging time (US-210)', () => {
  it('converts a half day with the workday it was created under: 8.03 gives 4.02, kept on the row', async () => {
    h.as(h.U.fin, 'finance');
    const settings = await h.rates.updateWorkday({ workdayHours: '8.03' }, randomUUID());
    try {
      h.as(h.U.emp, 'operations_officer');
      const entry = await h.entries.create(
        entryBody(project, { unit: 'half_day', quantity: '1' }),
        randomUUID(),
      );
      expect(entry.hours).toBe('4.02');
      expect((await entryRow(h, entry.id)).workdayHours).toBe('8.03');
    } finally {
      h.as(h.U.fin, 'finance');
      await h.rates.updateWorkday(
        { workdayHours: '8', expectedVersion: settings.version },
        randomUUID(),
      );
    }
  });

  it('refuses time on a draft or planned project (409), and accepts it on hold', async () => {
    for (const status of ['draft', 'planned'] as const) {
      const p = await newProject(h, { pm: h.U.pm, members: [h.U.emp], status });
      h.as(h.U.emp, 'operations_officer');
      const error = await httpErrorOf(h.entries.create(entryBody(p), randomUUID()));
      expect(error.getStatus()).toBe(409);
    }
    const held = await newProject(h, { pm: h.U.pm, members: [h.U.emp], status: 'on_hold' });
    h.as(h.U.emp, 'operations_officer');
    expect((await h.entries.create(entryBody(held), randomUUID())).status).toBe('draft');
  });

  it('refuses someone off the team (403) and a work item of no project of the entity (400)', async () => {
    h.as(h.U.empB, 'operations_officer');
    expect(
      (await httpErrorOf(h.entries.create(entryBody(project), randomUUID()))).getStatus(),
    ).toBe(403);
    h.as(h.U.emp, 'operations_officer');
    const badItem = h.entries.create(
      entryBody(project, { workItemId: randomUUID() }),
      randomUUID(),
    );
    expect((await httpErrorOf(badItem)).getStatus()).toBe(400);
  });

  it('lets the Project Manager log time on their own project without a team row', async () => {
    h.as(h.U.pm, 'pmo');
    expect((await h.entries.create(entryBody(project), randomUUID())).userId).toBe(h.U.pm);
  });
});

describe('editing and deleting', () => {
  it('edits and deletes a draft, but a submitted entry is locked: edit and delete answer 409', async () => {
    h.as(h.U.emp, 'operations_officer');
    const draft = await h.entries.create(entryBody(project), randomUUID());
    const edited = await h.entries.update(
      draft.id,
      draft.version,
      entryBody(project, { quantity: '6.5' }),
      randomUUID(),
    );
    expect(edited).toMatchObject({ hours: '6.50', version: 2 });
    await h.entries.remove(edited.id, edited.version, randomUUID());
    expect((await httpErrorOf(h.entries.get(edited.id))).getStatus()).toBe(404);

    const { id } = await submittedEntry(h, h.U.emp, 'operations_officer', project);
    const row = await entryRow(h, id);
    expect(row.status).toBe('submitted');
    const edit = await httpErrorOf(
      h.entries.update(id, row.version, entryBody(project, { quantity: '2' }), randomUUID()),
    );
    expect(edit.getStatus()).toBe(409);
    expect(bodyOf(edit).code).toBe('conflict');
    expect((await httpErrorOf(h.entries.remove(id, row.version, randomUUID()))).getStatus()).toBe(
      409,
    );
    expect((await entryRow(h, id)).hours).toBe('8.00');
  });

  it("answers 404 for another person's entry and 409 for a stale version", async () => {
    h.as(h.U.emp, 'operations_officer');
    const draft = await h.entries.create(entryBody(project), randomUUID());
    h.as(h.U.emp2, 'operations_officer');
    const other = h.entries.update(draft.id, draft.version, entryBody(project), randomUUID());
    expect((await httpErrorOf(other)).getStatus()).toBe(404);
    expect((await httpErrorOf(h.entries.get(draft.id))).getStatus()).toBe(404);
    h.as(h.U.emp, 'operations_officer');
    const stale = h.entries.update(draft.id, 7, entryBody(project), randomUUID());
    expect((await httpErrorOf(stale)).getStatus()).toBe(409);
  });
});

describe('reading', () => {
  it('lists own entries; all of them only with timesheet.read at all', async () => {
    h.as(h.U.emp2, 'operations_officer');
    await h.entries.create(entryBody(project), randomUUID());
    const own = await h.entries.list({ who: 'own', limit: 50, offset: 0 });
    expect(own.rows.every((r) => r.userId === h.U.emp2)).toBe(true);
    expect(
      (await httpErrorOf(h.entries.list({ who: 'all', limit: 50, offset: 0 }))).getStatus(),
    ).toBe(403);
    h.as(h.U.fin, 'finance');
    const all = await h.entries.list({ who: 'all', projectId: project, limit: 200, offset: 0 });
    expect(new Set(all.rows.map((r) => r.userId))).toEqual(new Set([h.U.emp, h.U.emp2, h.U.pm]));
  });
});
