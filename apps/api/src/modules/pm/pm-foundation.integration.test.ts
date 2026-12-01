// Integration tests for the PM foundation (P5-U4): the project row lock, project reach, the US-209 PM check, the
// read-only project rule and the 40P01 retry of withPmTx, against a real Postgres (createTestDatabase: real
// migrations, the real bos_app role). Run: pnpm --filter @bos/api exec vitest run src/modules/pm/pm-foundation.integration.test.ts
import 'reflect-metadata';

import {
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db } from '../../platform/db/db.module';
import { systemActor, type TxScope, withTx } from '../../platform/db/tx';
import {
  assertIsProjectManager,
  assertProjectEditable,
  assertProjectReach,
  isTeamMember,
  loadProject,
  lockProject,
  type PmProject,
} from './pm-access';
import { PM_RULE_DETAIL } from './pm-errors';
import { PM_TX_MAX_ATTEMPTS, withPmTx } from './pm-tx';
import { pmPrincipal, type PmSeededProject, seedPmProject } from './testing/pm.fixture';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;

/** Two projects of one entity, and a project of another tenant. */
let a: PmSeededProject;
let b: PmSeededProject;
let foreign: PmSeededProject;

const actor = () => systemActor('pm-foundation-test');

function inTx<T>(scope: TxScope, fn: Parameters<typeof withTx<T>>[3]): Promise<T> {
  return withTx(db, scope, actor(), fn);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  a = await seedPmProject(appPool, db);
  b = await seedPmProject(appPool, db, { scope: a.scope, name: 'Office move' });
  foreign = await seedPmProject(appPool, db);
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('the fixture', () => {
  it('seeds the five default states with Todo as the default, and the PM and two members on the team', async () => {
    const states = await inTx(a.scope, (tx) =>
      tx.execute<{ id: string; group: string; is_default: boolean }>(
        sql`SELECT id, "group", is_default FROM app.pm_states WHERE project_id = ${a.projectId}::uuid`,
      ),
    );
    expect(states.rows).toHaveLength(5);
    expect(states.rows.filter((s) => s.is_default).map((s) => s.group)).toEqual(['unstarted']);
    expect(new Set(states.rows.map((s) => s.id))).toEqual(new Set(Object.values(a.states)));

    await inTx(a.scope, async (tx) => {
      for (const userId of [a.pmUserId, ...a.memberUserIds]) {
        expect(await isTeamMember(tx, a.scope, a.projectId, userId)).toBe(true);
      }
      expect(await isTeamMember(tx, a.scope, a.projectId, a.outsiderUserId)).toBe(false);
      expect(await isTeamMember(tx, a.scope, b.projectId, a.memberUserIds[0])).toBe(false);
    });
  });
});

describe('lockProject and loadProject', () => {
  it('return the project row', async () => {
    const expected: PmProject = {
      id: a.projectId,
      projectManagerUserId: a.pmUserId,
      salesOrderId: a.salesOrderId,
      customerPartyId: a.customerPartyId,
      status: 'draft',
    };
    await expect(inTx(a.scope, (tx) => lockProject(tx, a.scope, a.projectId))).resolves.toEqual(
      expected,
    );
    await expect(inTx(a.scope, (tx) => loadProject(tx, a.scope, a.projectId))).resolves.toEqual(
      expected,
    );
  });

  it('lockProject holds the row until commit: a second connection cannot take it (55P03)', async () => {
    // A superuser connection, so row security cannot hide the row: NOWAIT must meet the lock, not an empty result.
    const admin = new Pool({ connectionString: testDb.adminUrl, max: 1 });
    try {
      const refused = await withPmTx(db, a.scope, actor(), async (tx) => {
        await lockProject(tx, a.scope, a.projectId);
        return admin
          .query('SELECT id FROM app.projects WHERE id = $1 FOR NO KEY UPDATE NOWAIT', [
            a.projectId,
          ])
          .then(
            () => undefined,
            (error: unknown) => error,
          );
      });
      expect((refused as { code?: unknown } | undefined)?.code).toBe('55P03');
      // Released at commit.
      const after = await admin.query(
        'SELECT id FROM app.projects WHERE id = $1 FOR NO KEY UPDATE NOWAIT',
        [a.projectId],
      );
      expect(after.rowCount).toBe(1);
    } finally {
      await admin.end();
    }
  });

  it("answer another tenant's project id with 404", async () => {
    await expect(
      inTx(a.scope, (tx) => lockProject(tx, a.scope, foreign.projectId)),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      inTx(a.scope, (tx) => loadProject(tx, a.scope, foreign.projectId)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('assertProjectReach', () => {
  const reach = (
    who: ReturnType<typeof pmPrincipal>,
    project: PmSeededProject,
    onDeny: 'not_found' | 'forbidden',
  ) =>
    inTx(project.scope, async (tx) => {
      const row = await loadProject(tx, project.scope, project.projectId);
      await assertProjectReach(tx, project.scope, who, 'pm.work_item.read', row, { onDeny });
    });

  it('lets a PMO caller (grant scope all) reach any project, team or not', async () => {
    const pmo = pmPrincipal('pmo', { scope: a.scope, userId: a.outsiderUserId });
    await expect(reach(pmo, a, 'forbidden')).resolves.toBeUndefined();
    await expect(reach(pmo, b, 'forbidden')).resolves.toBeUndefined();
  });

  it('lets an own-grant caller reach only a project they manage or are on the team of', async () => {
    // operations_officer holds pm.work_item.read at `own` (projectMemberGrants).
    const member = pmPrincipal('operations_officer', {
      scope: a.scope,
      userId: a.memberUserIds[0],
    });
    const pm = pmPrincipal('operations_officer', { scope: a.scope, userId: a.pmUserId });
    const outsider = pmPrincipal('operations_officer', {
      scope: a.scope,
      userId: a.outsiderUserId,
    });
    await expect(reach(member, a, 'not_found')).resolves.toBeUndefined();
    await expect(reach(pm, a, 'not_found')).resolves.toBeUndefined();
    await expect(reach(member, b, 'not_found')).rejects.toBeInstanceOf(NotFoundException);
    await expect(reach(member, b, 'forbidden')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(reach(outsider, a, 'forbidden')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a caller without the permission even on their own project', async () => {
    const noGrant = {
      ...pmPrincipal('operations_officer', { scope: a.scope, userId: a.pmUserId }),
    };
    noGrant.grants = new Map();
    await expect(reach(noGrant, a, 'not_found')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('assertIsProjectManager', () => {
  const project = (): PmProject => ({
    id: a.projectId,
    projectManagerUserId: a.pmUserId,
    salesOrderId: a.salesOrderId,
    customerPartyId: a.customerPartyId,
    status: 'active',
  });

  it('refuses a Founder who is not the PM with 403 pm_only, and passes the PM', () => {
    const founder = pmPrincipal('founder', { scope: a.scope, userId: a.outsiderUserId });
    let refused: unknown;
    try {
      assertIsProjectManager(founder, project());
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(ForbiddenException);
    expect((refused as ForbiddenException).getResponse()).toMatchObject({ code: 'pm_only' });

    const pm = pmPrincipal('operations_officer', { scope: a.scope, userId: a.pmUserId });
    expect(() => assertIsProjectManager(pm, project())).not.toThrow();
  });
});

describe('assertProjectEditable', () => {
  const withStatus = (status: string): PmProject => ({
    id: a.projectId,
    projectManagerUserId: a.pmUserId,
    salesOrderId: null,
    customerPartyId: null,
    status,
  });

  it('refuses a completed or cancelled project with 422 project_read_only', () => {
    // Literal statuses, not the exported list: emptying the list must fail this test.
    for (const status of ['completed', 'cancelled']) {
      let refused: unknown;
      try {
        assertProjectEditable(withStatus(status));
      } catch (error) {
        refused = error;
      }
      expect(refused).toBeInstanceOf(UnprocessableEntityException);
      expect((refused as UnprocessableEntityException).getResponse()).toMatchObject({
        code: 'unprocessable',
        details: { [PM_RULE_DETAIL]: 'project_read_only' },
      });
    }
  });

  it('lets every other status through, including ones added after this module', () => {
    for (const status of ['draft', 'planned', 'active', 'on_hold', 'awaiting_customer', 'uat']) {
      expect(() => assertProjectEditable(withStatus(status))).not.toThrow();
    }
  });
});

describe('withPmTx', () => {
  const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });

  it('runs the whole transaction again after a deadlock (40P01) and returns the retry result', async () => {
    let calls = 0;
    const result = await withPmTx(db, a.scope, actor(), async (tx) => {
      calls += 1;
      await lockProject(tx, a.scope, a.projectId);
      if (calls === 1) throw deadlock();
      return 'done';
    });
    expect(result).toBe('done');
    expect(calls).toBe(2);
  });

  it('also sees a 40P01 wrapped as a cause, and gives up after the last attempt', async () => {
    let calls = 0;
    await expect(
      withPmTx(db, a.scope, actor(), () => {
        calls += 1;
        return Promise.reject(new Error('query failed', { cause: deadlock() }));
      }),
    ).rejects.toThrow('query failed');
    expect(calls).toBe(PM_TX_MAX_ATTEMPTS);
  });

  it('does not retry any other error', async () => {
    let calls = 0;
    const unique = Object.assign(new Error('duplicate key'), { code: '23505' });
    await expect(
      withPmTx(db, a.scope, actor(), () => {
        calls += 1;
        return Promise.reject(unique);
      }),
    ).rejects.toBe(unique);
    expect(calls).toBe(1);
  });
});
