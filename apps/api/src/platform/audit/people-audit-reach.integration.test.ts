// The People audit reach loader (P7 unit H04, tests L1 to L3 and E1) on a real Postgres: it reads the caller's own
// employee ids and today's functional direct reports inside the caller's transaction, keeps a suspended report and
// drops an exited, future, ended or project report, excludes an exited manager identity even when its login stays
// (ruling 6), and the export path shows a manager a direct report's assignment row while a stranger's stays withheld.
// Real: migrations, bos_app queries under row-level security, the audit triggers. Faked: the principal.
// Run: pnpm --filter @bos/api exec vitest run src/platform/audit/people-audit-reach.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { Permission, RehireEmployeeBody, Scope } from '@bos/contracts';
import { createParty } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Db, DbTransaction } from '../db/db.module';
import {
  addDays,
  addEmployee,
  addManagerRow,
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  exec,
  fakeCaller,
  HR_GRANTS,
  type StructureWorld,
} from '../../modules/employees/structure/test/harness';
import type { Principal } from '../authz/principal';
import { READ_ONLY, systemActor, withTx } from '../db/tx';
import { AuditService } from './audit.service';
import { loadPeopleAuditReach } from './people-audit-reach';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
const today = kathmanduDateString(new Date());

/** Holds the export's first bounded page before its search executes so another transaction can revoke team reach. */
function dbPausingBeforeAuditSearch(
  db: Db,
  searchReady: () => void,
  continueSearch: Promise<void>,
): Db {
  const wrapTx = (tx: DbTransaction): DbTransaction => {
    let executeCount = 0;
    return new Proxy(tx, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (property === 'execute' && typeof value === 'function')
          return (...args: unknown[]) => {
            executeCount += 1;
            const execute = value as (...args: unknown[]) => Promise<unknown>;
            if (executeCount === 2)
              return searchReadyThenContinue(execute, target, args, searchReady, continueSearch);
            return execute.apply(target, args);
          };
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => method.apply(target, args);
      },
    });
  };
  return new Proxy(db, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (property === 'transaction')
        return (run: (tx: DbTransaction) => Promise<unknown>, ...args: unknown[]) =>
          method.call(target, (tx: DbTransaction) => run(wrapTx(tx)), ...args);
      return (...args: unknown[]) => method.apply(target, args);
    },
  });
}

async function searchReadyThenContinue(
  execute: (...args: unknown[]) => Promise<unknown>,
  tx: DbTransaction,
  args: unknown[],
  searchReady: () => void,
  continueSearch: Promise<void>,
): Promise<unknown> {
  searchReady();
  await continueSearch;
  return execute.apply(tx, args);
}

/** The employees of L1's world, by why M reaches each one or not. */
type FixtureKey = 'me' | 'r1' | 'r2' | 'rx' | 'f' | 'e' | 'p' | 'o' | 'other';
interface FixtureEmployee {
  employeeId: string;
  userId: string | null;
}
let E: Record<FixtureKey, FixtureEmployee>;
/** R1's current manager row (a direct report's, kept in an export) and a stranger's (withheld). */
let r1AssignmentId: string;
let strangerAssignmentId: string;

function principalOf(userId: string, grants: [Permission, Scope][]): Principal {
  return fakeCaller(w, new Map(grants), userId).current().principal;
}

function userIdOf(key: FixtureKey): string {
  const userId = E[key].userId;
  if (userId === null) throw new Error(`the ${key} employee must have a login`);
  return userId;
}

async function addProject(): Promise<string> {
  const { partyId } = await createParty(w.appPool, {
    tenantId: w.scope.tenantId,
    kind: 'customer',
    organizationId: w.scope.organizationId,
  });
  await exec(
    w,
    sql`INSERT INTO app.customers (id, tenant_id, number, legal_name, name_norm, address_line, address_city)
        VALUES (${partyId}, ${w.scope.tenantId}, ${`CUS-${partyId.slice(0, 8)}`}, 'Acme Pvt. Ltd.', 'acme',
                'Durbar Marg 1', 'Kathmandu')`,
  );
  const id = randomUUID();
  await exec(
    w,
    sql`INSERT INTO app.projects (id, tenant_id, organization_id, code, name, origin, type, customer_party_id,
          project_manager_user_id, manual_reason)
        VALUES (${id}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${`PRJ-${id.slice(0, 8)}`}, 'Bridge',
                'manual', 'software', ${partyId}, ${w.hrUserId}, 'No handover yet')`,
  );
  return id;
}

/** The loader's two sets as sorted arrays, for whole-value comparison in one transaction as the caller. */
async function reachFor(p: Principal | undefined): Promise<{ own: string[]; team: string[] }> {
  const reach = await withTx(
    w.db,
    w.scope,
    systemActor('test'),
    (tx) => loadPeopleAuditReach(tx, w.scope, p),
    READ_ONLY,
  );
  return { own: [...reach.ownEmployeeIds].sort(), team: [...reach.teamEmployeeIds].sort() };
}

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
  E = {
    me: await addEmployee(w, { withLogin: true, legalName: 'Manny Manager' }),
    r1: await addEmployee(w, { withLogin: true, legalName: 'Rita Report' }),
    r2: await addEmployee(w, { withLogin: true, status: 'suspended', legalName: 'Ravi Report' }),
    rx: await addEmployee(w, { withLogin: true, status: 'exited', legalName: 'Rex Report' }),
    f: await addEmployee(w, { legalName: 'Fiona Future' }),
    e: await addEmployee(w, { legalName: 'Evan Ended' }),
    p: await addEmployee(w, { legalName: 'Priya Project' }),
    other: await addEmployee(w, { withLogin: true, legalName: 'Otto Other' }),
    o: await addEmployee(w, { withLogin: true, legalName: 'Olga Outsider' }),
  };
  const me = E.me.employeeId;
  r1AssignmentId = await addManagerRow(w, E.r1.employeeId, me, addDays(today, -30));
  await addManagerRow(w, E.r2.employeeId, me, today, today);
  await addManagerRow(w, E.rx.employeeId, me, addDays(today, -30));
  await addManagerRow(w, E.f.employeeId, me, addDays(today, 1));
  await addManagerRow(w, E.e.employeeId, me, addDays(today, -30), addDays(today, -1));
  strangerAssignmentId = await addManagerRow(
    w,
    E.o.employeeId,
    E.other.employeeId,
    addDays(today, -30),
  );
  const projectId = await addProject();
  await buildServices(w, fakeCaller(w, HR_GRANTS)).managerRows.add(
    E.p.employeeId,
    { managerEmployeeId: me, kind: 'project', projectId, effectiveFrom: addDays(today, -30) },
    randomUUID(),
  );
});

afterAll(async () => {
  await closeStructureWorld(w);
});

describe('the People audit reach loader', () => {
  it('L1 loads the caller’s own and direct-report employee ids', async () => {
    const p = principalOf(userIdOf('me'), [['employee.read', 'own']]);
    expect(await reachFor(p)).toEqual({
      own: [E.me.employeeId],
      team: [E.r1.employeeId, E.r2.employeeId].sort(),
    });
  });

  it('L2 an own holder of a non-team permission gets own ids and no team', async () => {
    const p = principalOf(userIdOf('me'), [['employee.identifier.read', 'own']]);
    expect(await reachFor(p)).toEqual({ own: [E.me.employeeId], team: [] });
  });

  it('L3 an exited manager keeps their own ids, loses the old team, and the rehire reaches only the new one', async () => {
    const manager = await addEmployee(w, {
      withLogin: true,
      status: 'exited',
      legalName: 'Leaver Manager',
    });
    const oldReport = await addEmployee(w, { legalName: 'Old Team Report' });
    await addManagerRow(w, oldReport.employeeId, manager.employeeId, addDays(today, -30));
    const managerUserId = manager.userId;
    if (managerUserId === null) throw new Error('the exited manager must keep a login');
    const p = principalOf(managerUserId, [['employee.read', 'own']]);

    // Before the rehire: the exited manager's own row stays readable; the old team is gone even though the
    // assignment is still open and the login is active (ruling 6).
    expect(await reachFor(p)).toEqual({ own: [manager.employeeId], team: [] });

    const body: RehireEmployeeBody = {
      employeeNo: `RH-${randomUUID().slice(0, 8)}`,
      joinDate: today,
      employmentType: 'permanent',
      linkUser: true,
    };
    const rehired = await buildServices(w, fakeCaller(w, HR_GRANTS)).employees.rehire(
      manager.employeeId,
      body,
      randomUUID(),
    );
    const newReport = await addEmployee(w, { legalName: 'New Team Report' });
    await addManagerRow(w, newReport.employeeId, rehired.id, addDays(today, -30));

    // Both records of the login stay readable as the caller's own; only the new current identity's team arrives.
    expect(await reachFor(p)).toEqual({
      own: [manager.employeeId, rehired.id].sort(),
      team: [newReport.employeeId],
    });
  });

  it("E1 an export shows the manager a direct report's assignment row and not a stranger's", async () => {
    const p = principalOf(userIdOf('me'), [
      ['audit.export', 'all'],
      ['employee.read', 'own'],
    ]);
    // A marker that exists only inside an image of the withheld stranger row. The CSV has no before/after column,
    // so it can never leak there; the assertion pins that the export cannot widen what the filter withheld.
    const canonicalMarker = `canonical-only-${randomUUID()}`;
    await exec(
      w,
      sql`UPDATE app.employee_manager_assignments SET end_reason = ${canonicalMarker} WHERE id = ${strangerAssignmentId}`,
    );

    const chunks: string[] = [];
    await withTx(
      w.db,
      w.scope,
      { kind: 'user', id: p.userId, correlationId: `test-${randomUUID()}` },
      (tx) =>
        new AuditService(w.db).exportCsv(
          tx,
          w.scope,
          { entityType: 'employee_manager_assignments' },
          p,
          (chunk) => chunks.push(chunk),
        ),
      { audit: 'lazy' },
    );

    const csv = chunks.join('');
    expect(csv).toContain(r1AssignmentId);
    expect(csv).not.toContain(strangerAssignmentId);
    expect(csv).not.toContain(canonicalMarker);
  });

  it('rechecks audit export reach after a page query races with team revocation', async () => {
    const manager = await addEmployee(w, { withLogin: true });
    const report = await addEmployee(w);
    const assignmentId = await addManagerRow(
      w,
      report.employeeId,
      manager.employeeId,
      addDays(today, -30),
    );
    const managerUserId = manager.userId;
    if (managerUserId === null) throw new Error('the manager must have a login');
    const p = principalOf(managerUserId, [
      ['audit.export', 'all'],
      ['employee.read', 'own'],
    ]);

    let signalSearch!: () => void;
    const searchReady = new Promise<void>((resolve) => {
      signalSearch = resolve;
    });
    let allowSearch!: () => void;
    const continueSearch = new Promise<void>((resolve) => {
      allowSearch = resolve;
    });
    const gatedDb = dbPausingBeforeAuditSearch(w.db, signalSearch, continueSearch);
    const chunks: string[] = [];
    const exportPromise = withTx(
      gatedDb,
      w.scope,
      { kind: 'user', id: p.userId, correlationId: `test-${randomUUID()}` },
      (tx) =>
        new AuditService(gatedDb).exportCsv(
          tx,
          w.scope,
          { entityType: 'employee_manager_assignments' },
          p,
          (chunk) => chunks.push(chunk),
        ),
      { audit: 'lazy' },
    );

    await searchReady;
    try {
      await exec(
        w,
        sql`UPDATE app.employee_manager_assignments
            SET effective_to = ${addDays(today, -1)}, end_reason = 'ACCESS REVOKED DURING EXPORT'
            WHERE id = ${assignmentId}`,
      );
    } finally {
      allowSearch();
    }
    await exportPromise;

    expect(chunks.join('')).not.toContain(assignmentId);
  }, 30_000);
});
