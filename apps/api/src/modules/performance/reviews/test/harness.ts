// Test harness for performance review integration tests (P7 unit H25; left out of build via src/**/test/**).
import { randomUUID } from 'node:crypto';

import type { Permission, PerformanceTemplateSpec, Scope } from '@bos/contracts';
import {
  createDb,
  createStaffUser,
  createTenantWithEntity,
  employeeManagerAssignments,
  employees,
  notifications,
  organizations,
  performanceCycles,
  performanceReviews,
  performanceTemplates,
  performanceTemplateVersions,
  projects,
  projectTeamMembers,
  scoped,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { asc } from 'drizzle-orm';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { Db } from '../../../../platform/db/db.module';
import {
  READ_ONLY,
  systemActor,
  withTx,
  type DbTransaction,
  type TxScope,
} from '../../../../platform/db/tx';
import { DocumentsService } from '../../../../platform/documents/documents.service';
import { NotifyService, type NotifyInput } from '../../../../platform/notify/notify.service';
import { EmployeesCaller } from '../../../employees/employees.caller';
import { EmployeesService } from '../../../employees/employees.service';
import { ReportingLineService } from '../../../employees/structure/reporting-line.service';
import { StructureReadService } from '../../../employees/structure/structure-read.service';
import { PerformanceCaller } from '../../performance.caller';
import { PerformanceTileProvider } from '../../performance.my-work';
import { PerformanceReviewOwnerPolicy } from '../performance-review-document.policy';
import { PerformanceGoalsService } from '../review-goals.service';
import { PerformanceReviewPartsService } from '../review-parts.service';
import { PerformanceReviewsService } from '../reviews.service';
import { SPEC } from './spec.test-helpers';

export { SPEC };

export const DAY7 = (): Date => new Date('2026-12-07T06:00:00Z');
export const DAY11 = (): Date => new Date('2026-12-11T06:00:00Z');

export const OWN = new Map<string, 'own' | 'all'>([
  ['performance.read', 'own'],
  ['performance.respond', 'own'],
]);

export const HR = new Map<string, 'own' | 'all'>([
  ['performance.read', 'all'],
  ['performance.respond', 'own'],
  ['performance.manage', 'all'],
]);

export interface ReviewWorld {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  idpOrgId: string;
  scopeA: TxScope;
  scopeB: TxScope;
  users: { emp: string; mgr: string; cur: string; pm: string; hr: string; other: string };
  emps: { emp: string; mgr: string; cur: string; pm: string; hr: string; other: string };
  projectP1: string;
  projectP2: string;
  projectP3: string;
  cycleId: string;
  reviewId: string;
}

export async function createReviewWorld(): Promise<ReviewWorld> {
  const testDb = await createTestDatabase();
  const { db: rawDb, pool: appPool } = createDb(testDb.appUrl, { max: 6 });
  const db = rawDb as unknown as Db;
  const { pool: ownerPool } = createDb(testDb.ownerUrl, { max: 2 });
  const tenant = await createTenantWithEntity(appPool);
  const scopeA: TxScope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const orgBId = randomUUID();
  const scopeB: TxScope = { tenantId: tenant.tenantId, organizationId: orgBId };

  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.insert(organizations).values({
      id: orgBId,
      tenantId: tenant.tenantId,
      organizationId: orgBId,
      code: `B-${orgBId.slice(0, 6)}`,
      name: 'Entity B',
      legalName: 'Entity B Ltd',
      isDefault: false,
    });
  });

  const makeUser = async () =>
    (await createStaffUser(appPool, { ...scopeA, idpOrgId: tenant.idpOrgId })).userId;

  const users = {
    emp: await makeUser(),
    mgr: await makeUser(),
    cur: await makeUser(),
    pm: await makeUser(),
    hr: await makeUser(),
    other: await makeUser(),
  };

  const makeEmployee = async (no: string, legalName: string, userId: string) =>
    withTx(db, scopeA, systemActor('test'), async (tx) => {
      const [row] = await tx
        .insert(employees)
        .values({
          ...scopeA,
          employeeNo: no,
          legalName,
          employmentType: 'permanent',
          status: 'active',
          userId,
          createdBy: users.hr,
        })
        .returning({ id: employees.id });
      return row!.id;
    });

  const emps = {
    emp: await makeEmployee('E-001', 'Anita Break', users.emp),
    mgr: await makeEmployee('E-002', 'Manny Jer', users.mgr),
    cur: await makeEmployee('E-003', 'Cora Current', users.cur),
    pm: await makeEmployee('E-004', 'Pat Manager', users.pm),
    hr: await makeEmployee('E-005', 'Harry HR', users.hr),
    other: await makeEmployee('E-006', 'Oscar Other', users.other),
  };

  const { projectP1, projectP2, projectP3, cycleId, reviewId } = await withTx(
    db,
    scopeA,
    systemActor('test'),
    async (tx) => {
      await tx.insert(employeeManagerAssignments).values({
        ...scopeA,
        employeeId: emps.emp,
        managerEmployeeId: emps.cur,
        kind: 'functional',
        effectiveFrom: '2026-12-01',
        createdBy: users.hr,
      });

      const [p1] = await tx
        .insert(projects)
        .values({
          ...scopeA,
          code: 'P-001',
          name: 'Project Alpha',
          origin: 'manual',
          type: 'service',
          manualReason: 'Test project P1',
          projectManagerUserId: users.pm,
          createdBy: users.hr,
        })
        .returning({ id: projects.id });
      const [p2] = await tx
        .insert(projects)
        .values({
          ...scopeA,
          code: 'P-002',
          name: 'Project Beta',
          origin: 'manual',
          type: 'service',
          manualReason: 'Test project P2',
          projectManagerUserId: users.pm,
          createdBy: users.hr,
        })
        .returning({ id: projects.id });
      const [p3] = await tx
        .insert(projects)
        .values({
          ...scopeA,
          code: 'P-003',
          name: 'Project Self',
          origin: 'manual',
          type: 'service',
          manualReason: 'Test project P3',
          projectManagerUserId: users.emp,
          createdBy: users.hr,
        })
        .returning({ id: projects.id });

      await tx.insert(projectTeamMembers).values([
        { ...scopeA, projectId: p1!.id, userId: users.emp, projectRole: 'Developer' },
        { ...scopeA, projectId: p3!.id, userId: users.emp, projectRole: 'Lead' },
      ]);

      const [tpl] = await tx
        .insert(performanceTemplates)
        .values({ ...scopeA, name: 'Annual review', createdBy: users.hr })
        .returning({ id: performanceTemplates.id });

      const [ver] = await tx
        .insert(performanceTemplateVersions)
        .values({
          ...scopeA,
          templateId: tpl!.id,
          versionNo: 1,
          spec: SPEC,
          status: 'published',
          publishedBy: users.hr,
          publishedAt: new Date('2026-12-01T00:00:00Z'),
          createdBy: users.hr,
        })
        .returning({ id: performanceTemplateVersions.id });

      const [cycle] = await tx
        .insert(performanceCycles)
        .values({
          ...scopeA,
          name: 'Annual review 2026',
          periodStart: '2026-01-01',
          periodEnd: '2026-12-31',
          templateVersionId: ver!.id,
          status: 'self_review',
          selfDue: '2026-12-10',
          managerDue: '2026-12-20',
          openedAt: new Date('2026-12-01T00:00:00Z'),
          createdBy: users.hr,
        })
        .returning({ id: performanceCycles.id });

      const [rev] = await tx
        .insert(performanceReviews)
        .values({
          ...scopeA,
          cycleId: cycle!.id,
          employeeId: emps.emp,
          managerEmployeeId: emps.mgr,
          status: 'not_started',
        })
        .returning({ id: performanceReviews.id });

      return {
        projectP1: p1!.id,
        projectP2: p2!.id,
        projectP3: p3!.id,
        cycleId: cycle!.id,
        reviewId: rev!.id,
      };
    },
  );

  return {
    testDb,
    appPool,
    ownerPool,
    db,
    idpOrgId: tenant.idpOrgId,
    scopeA,
    scopeB,
    users,
    emps,
    projectP1,
    projectP2,
    projectP3,
    cycleId,
    reviewId,
  };
}

export async function closeReviewWorld(w: ReviewWorld | undefined): Promise<void> {
  await w?.appPool.end();
  await w?.ownerPool.end();
  await w?.testDb.drop();
}

export function makePrincipal(
  w: ReviewWorld,
  userId: string,
  grants: Map<string, 'own' | 'all'>,
  scope: TxScope = w.scopeA,
): Principal {
  return {
    userId,
    zitadelUserId: `z-${userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: w.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: grants as Map<Permission, Scope>,
  };
}

export function fakeCaller(
  w: ReviewWorld,
  userId: string,
  grants: Map<string, 'own' | 'all'>,
  scope: TxScope = w.scopeA,
): PerformanceCaller {
  const p = makePrincipal(w, userId, grants, scope);
  return {
    current: () => ({
      scope,
      actor: { kind: 'user', id: userId, correlationId: `test-${randomUUID()}` },
      principal: p,
    }),
  };
}

export function buildServices(
  w: ReviewWorld,
  caller: PerformanceCaller,
  clock: () => Date,
): {
  audit: AuditService;
  employeesService: EmployeesService;
  reviews: PerformanceReviewsService;
  parts: PerformanceReviewPartsService;
  goals: PerformanceGoalsService;
  policy: PerformanceReviewOwnerPolicy;
  tile: PerformanceTileProvider;
  notifyRows: () => Promise<{ userId: string; dedupeKey: string }[]>;
} {
  const audit = new AuditService(w.db);
  const empCaller: EmployeesCaller = caller;
  const reporting = new ReportingLineService();
  const employeesService = new EmployeesService(
    w.db,
    empCaller,
    audit,
    new StructureReadService(w.db, empCaller, reporting),
  );
  const unused = {} as never;
  const documents = new DocumentsService(w.db, unused, unused, unused, unused, audit);
  const notify = new NotifyService(w.db, unused, unused, unused);
  const reviews = new PerformanceReviewsService(
    w.db,
    caller,
    employeesService,
    reporting,
    documents,
    clock,
  );
  const parts = new PerformanceReviewPartsService(w.db, caller, reviews, notify);
  const goals = new PerformanceGoalsService(w.db, caller, reviews);
  const policy = new PerformanceReviewOwnerPolicy(w.db, reviews);
  const tile = new PerformanceTileProvider(w.db, caller, reviews);
  const notifyRows = async () =>
    withTx(
      w.db,
      w.scopeA,
      systemActor('test'),
      async (tx) => {
        const rows = await tx
          .select({ userId: notifications.userId, dedupeKey: notifications.dedupeKey })
          .from(notifications)
          .where(scoped(w.scopeA).where(notifications))
          .orderBy(asc(notifications.createdAt), asc(notifications.id));
        return rows.map((r) => ({ userId: r.userId, dedupeKey: r.dedupeKey ?? '' }));
      },
      READ_ONLY,
    );
  return { audit, employeesService, reviews, parts, goals, policy, tile, notifyRows };
}

export function makeDbNotify(scope: TxScope): NotifyService {
  return {
    async notifyUser(tx: DbTransaction, n: NotifyInput) {
      await tx
        .insert(notifications)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          userId: n.userId,
          title: n.title,
          body: n.body,
          link: n.link,
          dedupeKey: n.dedupeKey,
        })
        .onConflictDoNothing();
    },
  } as unknown as NotifyService;
}

export interface OwnerSqlClient {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
}

export async function inOwnerTx<T>(
  w: ReviewWorld,
  fn: (client: OwnerSqlClient) => Promise<T>,
  actorId = 'review-test',
): Promise<T> {
  const client = await w.ownerPool.connect();
  try {
    await client.query('BEGIN');
    for (const [key, value] of [
      ['bos.actor_kind', 'system'],
      ['bos.actor_id', `system:${actorId}`],
      ['bos.correlation_id', `${actorId}:${randomUUID()}`],
      ['bos.tenant_id', w.scopeA.tenantId],
      ['bos.organization_id', w.scopeA.organizationId],
    ]) {
      await client.query('SELECT set_config($1, $2, true)', [key, value]);
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function setReviewStatus(
  w: ReviewWorld,
  status: string,
  managerEmployeeId?: string | null,
): Promise<void> {
  await inOwnerTx(w, async (client) => {
    if (managerEmployeeId === undefined) {
      await client.query(`UPDATE app.performance_reviews SET status = $2 WHERE id = $1`, [
        w.reviewId,
        status,
      ]);
    } else {
      await client.query(
        `UPDATE app.performance_reviews SET status = $2, manager_employee_id = $3 WHERE id = $1`,
        [w.reviewId, status, managerEmployeeId],
      );
    }
  });
}

export async function setCycleSpec(w: ReviewWorld, spec: PerformanceTemplateSpec): Promise<void> {
  await inOwnerTx(w, async (client) => {
    const { rows } = await client.query<{ template_version_id: string }>(
      `SELECT template_version_id FROM app.performance_cycles WHERE id = $1`,
      [w.cycleId],
    );
    const versionId = rows[0]!.template_version_id;
    // Create a fresh published version to avoid the immutable published-version guard trigger.
    const { rows: tplRows } = await client.query<{ template_id: string; version_no: number }>(
      `SELECT template_id, max(version_no) OVER () AS version_no FROM app.performance_template_versions WHERE id = $1`,
      [versionId],
    );
    const nextNo = Number(tplRows[0]!.version_no) + 1;
    const { rows: newVer } = await client.query<{ id: string }>(
      `INSERT INTO app.performance_template_versions (tenant_id, organization_id, template_id, version_no, spec, status, published_by, published_at, created_by)
       VALUES ($1, $2, $3, $4, $5, 'published', $6, now(), $6) RETURNING id`,
      [
        w.scopeA.tenantId,
        w.scopeA.organizationId,
        tplRows[0]!.template_id,
        nextNo,
        JSON.stringify(spec),
        w.users.hr,
      ],
    );
    await client.query(`UPDATE app.performance_cycles SET template_version_id = $2 WHERE id = $1`, [
      w.cycleId,
      newVer[0]!.id,
    ]);
  });
}
