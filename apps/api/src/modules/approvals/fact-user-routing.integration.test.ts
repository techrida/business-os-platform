// Integration tests (real Postgres, needs Docker) for the fact_user step kind and the onStepDecided hook (D-P5-11):
// the person a request fact names gets the step in their inbox, may open and decide it without
// approvals.requests.act, and a subject hears each non-final approval inside the deciding transaction.
import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type Permission, type RoleKey, type Scope } from '@bos/contracts';
import {
  approvalActions,
  approvalRequests,
  approvalSteps,
  createDepartment,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { SKIP_LIVE_PUBLISHER_CHECK } from '../../../test/support/second-person';
import type { Principal } from '../../platform/authz/principal';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ApprovalsAdminService } from './admin.service';
import type { Caller } from './ports';
import { ApprovalsService } from './requests.service';
import { ApprovalsSlaService } from './sla.processor';

const DOCUMENT_TYPE = 'fact_user_test';
const scope = { tenantId: '', organizationId: '' };
let staffIdpOrgId = '';
const U = { submitter: '', head: '', pm: '', ops: '', mgmt: '', founder: '', stranger: '' };
const roles: Partial<Record<RoleKey, string[]>> = {};
const resetRoles = () => {
  roles.operations_head = [U.ops];
  roles.management = [U.mgmt];
  roles.founder = [U.founder];
};
const rolesOf = (id: string) =>
  (Object.keys(roles) as RoleKey[]).filter((r) => roles[r]?.includes(id) === true);

const allGrants = new Map<Permission, Scope>(PERMISSIONS.map((p) => [p, 'all']));
/** What every staff user holds: their own requests, not every request, and no approvals.requests.act. */
const staffBase = new Map<Permission, Scope>([['approvals.requests.read', 'own']]);
let grants = allGrants;
let me = '';
let now = new Date('2026-11-08T04:00:00Z');

const audit = { record: vi.fn(() => Promise.resolve(undefined)) };
type Notice = { userId?: string; link: string };
const notify = {
  notifyUser: vi.fn((_tx: unknown, _n: Notice) => Promise.resolve(undefined)),
  notifyRole: vi.fn((_tx: unknown, _role: string, _n: Notice) => Promise.resolve(undefined)),
};
const users = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn(() => Promise.resolve('someone@bos.test')),
};
const caller = {
  current: (): Caller => ({
    scope,
    actor: { kind: 'user' as const, id: me, correlationId: 'test-corr' },
    principal: {
      userId: me,
      zitadelUserId: `z-${me}`,
      ...scope,
      orgKind: 'staff',
      partyId: null,
      idpOrgId: staffIdpOrgId,
      roles: rolesOf(me),
      departmentId: null,
      status: 'active',
      grants,
    } satisfies Principal,
  }),
};
const onDecided = vi.fn((_tx: DbTransaction, _id: string, _outcome: string) =>
  Promise.resolve(undefined),
);
const onStepDecided = vi.fn(
  (
    _tx: DbTransaction,
    _id: string,
    _step: { seq: number; stepKey: string; deciderUserId: string; decidedAt: Date },
  ) => Promise.resolve(undefined),
);

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let service: ApprovalsService;
let departmentId = '';

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });

  const t = await createTenantWithEntity(ownerPool);
  Object.assign(scope, { tenantId: t.tenantId, organizationId: t.organizationId });
  staffIdpOrgId = t.idpOrgId;
  const mirror: Record<keyof typeof U, RoleKey[]> = {
    submitter: [],
    head: [],
    pm: [],
    ops: ['operations_head'],
    mgmt: ['management'],
    founder: ['founder'],
    stranger: [],
  };
  for (const key of Object.keys(U) as (keyof typeof U)[]) {
    U[key] = (
      await createStaffUser(ownerPool, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        idpOrgId: staffIdpOrgId,
        roleKeys: mirror[key],
      })
    ).userId;
  }
  resetRoles();
  ({ departmentId } = await createDepartment(ownerPool, scope));
  await withTx(db, scope, systemActor('test-seed'), (tx) =>
    tx.execute(sql`UPDATE app.departments SET head_user_id = ${U.head} WHERE id = ${departmentId}`),
  );

  service = new ApprovalsService(db, audit, notify, users, caller, () => now);
  const admin = new ApprovalsAdminService(db, audit, caller, () => now);
  service.registerSubject({ documentType: DOCUMENT_TYPE, onDecided, onStepDecided });
  me = U.founder;
  await admin.createWorkflow({
    key: DOCUMENT_TYPE,
    name: 'Timesheet-shaped route',
    spec: {
      documentType: DOCUMENT_TYPE,
      steps: [
        {
          id: 'line_manager',
          kind: 'department_head',
          fallbackRoles: ['operations_head', 'management'],
          reason: 'Line manager approval',
        },
        {
          id: 'project_manager',
          kind: 'fact_user',
          fact: 'projectManagerUserId',
          fallbackRoles: ['operations_head', 'management'],
          reason: 'Project Manager approval',
        },
      ],
      rules: [],
      distinctApprovers: true,
    },
  });
  // A second person publishes (F1-Q11): the founder saved the draft.
  me = U.mgmt;
  await admin.publish(DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRoles();
  grants = allGrants;
  now = new Date('2026-11-08T04:00:00Z');
});

const submit = (pm: string) =>
  withTx(db, scope, systemActor('test'), (tx) =>
    service.submit(tx, {
      documentType: DOCUMENT_TYPE,
      documentId: randomUUID(),
      documentNumber: `TS-${randomUUID().slice(0, 8)}`,
      title: 'Eight hours on the rollout',
      snapshot: { hours: '8.00' },
      facts: { departmentId, projectManagerUserId: pm },
      requesterUserId: U.submitter,
      sodUserIds: [U.submitter],
    }),
  );

const approve = (as: string, requestId: string, expectedVersion: number) => {
  me = as;
  return service.act(requestId, { action: 'approve', expectedVersion }, randomUUID());
};

const stepsOf = (requestId: string) =>
  db
    .select()
    .from(approvalSteps)
    .where(eq(approvalSteps.requestId, requestId))
    .orderBy(asc(approvalSteps.seq));

const requestOf = async (requestId: string) =>
  (await db.select().from(approvalRequests).where(eq(approvalRequests.id, requestId)))[0]!;

const setHead = (userId: string) =>
  withTx(db, scope, systemActor('test-seed'), (tx) =>
    tx.execute(sql`UPDATE app.departments SET head_user_id = ${userId} WHERE id = ${departmentId}`),
  );

const setStatus = (userId: string, status: 'active' | 'inactive') =>
  withTx(db, scope, systemActor('test-seed'), (tx) =>
    tx.execute(sql`UPDATE app.users SET status = ${status} WHERE id = ${userId}`),
  );

describe('fact_user steps (D-P5-11)', () => {
  it('stores the head, then the Project Manager the facts name', async () => {
    const { requestId, status } = await submit(U.pm);
    expect(status).toBe('pending');
    expect(
      (await stepsOf(requestId)).map((s) => [s.seq, s.kind, s.userId, s.roleKey, s.status]),
    ).toEqual([
      [1, 'department_head', U.head, null, 'active'],
      [2, 'fact_user', U.pm, null, 'waiting'],
    ]);
  });

  it('runs onStepDecided once for step 1, then onDecided alone for the final step', async () => {
    const { requestId } = await submit(U.pm);
    const first = await approve(U.head, requestId, 1);
    expect(first.status).toBe('pending');
    expect(onStepDecided).toHaveBeenCalledTimes(1);
    expect(onStepDecided.mock.calls[0]!.slice(2)).toEqual([
      { seq: 1, stepKey: 'line_manager', deciderUserId: U.head, decidedAt: now },
    ]);
    expect(onDecided).not.toHaveBeenCalled();

    const second = await approve(U.pm, requestId, 2);
    expect(second.status).toBe('approved');
    expect(onStepDecided).toHaveBeenCalledTimes(1);
    expect(onDecided).toHaveBeenCalledTimes(1);
    expect(onDecided.mock.calls[0]![2]).toBe('approved');
  });

  it('rolls the approval back when onStepDecided throws', async () => {
    const { requestId } = await submit(U.pm);
    onStepDecided.mockRejectedValueOnce(new Error('the subject refused the step'));
    await expect(approve(U.head, requestId, 1)).rejects.toThrow('the subject refused the step');
    expect(await requestOf(requestId)).toMatchObject({
      status: 'pending',
      currentSeq: 1,
      version: 1,
    });
    expect((await stepsOf(requestId)).map((s) => [s.status, s.decidedBy])).toEqual([
      ['active', null],
      ['waiting', null],
    ]);
    const actions = await db
      .select()
      .from(approvalActions)
      .where(eq(approvalActions.requestId, requestId));
    expect(actions.map((a) => a.action)).toEqual(['submit']);
    // Nobody was told about step 2 of a decision that never happened.
    expect(notify.notifyUser).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: U.pm }),
    );
  });

  it('does not call onStepDecided for a return', async () => {
    const { requestId } = await submit(U.pm);
    me = U.head;
    const returned = await service.act(
      requestId,
      { action: 'return', comment: 'Split the hours by task', expectedVersion: 1 },
      randomUUID(),
    );
    expect(returned.status).toBe('returned');
    expect(onStepDecided).not.toHaveBeenCalled();
    expect(onDecided.mock.calls[0]![2]).toBe('returned');
  });

  it('moves step 2 to the Operations Head when the PM left before step 1 was decided', async () => {
    const pm = (
      await createStaffUser(ownerPool, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        idpOrgId: staffIdpOrgId,
      })
    ).userId;
    const { requestId } = await submit(pm);
    await setStatus(pm, 'inactive');
    await approve(U.head, requestId, 1);
    expect((await stepsOf(requestId))[1]).toMatchObject({
      kind: 'fact_user',
      userId: null,
      roleKey: 'operations_head',
      status: 'active',
    });
    expect(notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: U.ops }),
    );
  });

  it('still runs onStepDecided when step 2 has nobody and the request blocks', async () => {
    const pm = (
      await createStaffUser(ownerPool, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        idpOrgId: staffIdpOrgId,
      })
    ).userId;
    const { requestId } = await submit(pm);
    await setStatus(pm, 'inactive');
    roles.operations_head = [];
    roles.management = [];
    const result = await approve(U.head, requestId, 1);
    expect(result.status).toBe('blocked');
    expect(onStepDecided).toHaveBeenCalledTimes(1);
    expect(onDecided).not.toHaveBeenCalled();
  });
});

describe('fallbackRoles steps: whoever the plan names, without approvals.requests.act', () => {
  it('sees the step in their inbox and its count, opens the request and decides it', async () => {
    const { requestId } = await submit(U.pm);
    await approve(U.head, requestId, 1);

    me = U.pm;
    grants = staffBase;
    const page = await service.inboxPage({});
    expect(page.items.map((i) => i.requestId)).toContain(requestId);
    expect(page.items.find((i) => i.requestId === requestId)?.activeStep).toMatchObject({
      seq: 2,
      kind: 'fact_user',
      userId: U.pm,
    });
    expect((await service.inboxCount()).count).toBe(page.total);
    expect((await service.get(requestId)).requestId).toBe(requestId);
    const decided = await approve(U.pm, requestId, 2);
    expect(decided.status).toBe('approved');
  });

  it('keeps the request from a staff member it does not name', async () => {
    const { requestId } = await submit(U.pm);
    await approve(U.head, requestId, 1);
    me = U.stranger;
    grants = staffBase;
    await expect(service.get(requestId)).rejects.toMatchObject({ status: 404 });
    await expect(approve(U.stranger, requestId, 2)).rejects.toMatchObject({ status: 404 });
    await expect(service.inboxPage({})).rejects.toMatchObject({ status: 403 });
  });

  it('gives the PM nothing while the step still waits on the line manager', async () => {
    const { requestId } = await submit(U.pm);
    me = U.pm;
    grants = staffBase;
    await expect(service.get(requestId)).rejects.toMatchObject({ status: 404 });
  });

  it('lets the line manager see, count, open and decide stage 1', async () => {
    const { requestId } = await submit(U.pm);
    me = U.head;
    grants = staffBase;
    const page = await service.inboxPage({});
    expect(page.items.find((i) => i.requestId === requestId)?.activeStep).toMatchObject({
      seq: 1,
      kind: 'department_head',
      userId: U.head,
    });
    expect((await service.inboxCount()).count).toBe(page.total);
    expect((await service.get(requestId)).requestId).toBe(requestId);
    const key = randomUUID();
    const body = { action: 'approve' as const, expectedVersion: 1 };
    const decided = await service.act(requestId, body, key);
    expect(decided).toMatchObject({ status: 'pending', currentSeq: 2 });
    // The exact retry replays the stored answer.
    expect(await service.act(requestId, body, key)).toEqual(decided);
  });

  it('lets an Operations Head without the grant decide a step escalated to their role', async () => {
    // The submitter is the PM, so stage 2 falls back to operations_head.
    const { requestId } = await submit(U.submitter);
    me = U.head;
    grants = staffBase;
    await approve(U.head, requestId, 1);
    expect((await stepsOf(requestId))[1]).toMatchObject({
      kind: 'fact_user',
      userId: null,
      roleKey: 'operations_head',
    });
    me = U.ops;
    const page = await service.inboxPage({});
    expect(page.items.map((i) => i.requestId)).toContain(requestId);
    expect((await service.inboxCount()).count).toBe(page.total);
    expect((await service.get(requestId)).requestId).toBe(requestId);
    expect((await approve(U.ops, requestId, 2)).status).toBe('approved');
  });

  it('gives the Operations Head nothing on a step that resolved to a person', async () => {
    const { requestId } = await submit(U.pm);
    me = U.ops;
    grants = staffBase;
    await expect(service.get(requestId)).rejects.toMatchObject({ status: 404 });
    await expect(approve(U.ops, requestId, 1)).rejects.toMatchObject({ status: 404 });
  });

  it('refuses a head who no longer heads the department', async () => {
    const { requestId } = await submit(U.pm);
    const other = (
      await createStaffUser(ownerPool, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        idpOrgId: staffIdpOrgId,
      })
    ).userId;
    await setHead(other);
    try {
      grants = staffBase;
      await expect(approve(U.head, requestId, 1)).rejects.toMatchObject({ status: 404 });
    } finally {
      await setHead(U.head);
    }
  });
});

describe('fact_user steps: duty and SLA', () => {
  const newStaff = async () =>
    (
      await createStaffUser(ownerPool, {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        idpOrgId: staffIdpOrgId,
      })
    ).userId;

  it('gives a PM without the grant an empty inbox, not a 403, once nothing waits on them', async () => {
    const pm = await newStaff();
    const { requestId } = await submit(pm);
    await approve(U.head, requestId, 1);
    grants = staffBase;
    await approve(pm, requestId, 2);
    me = pm;
    expect(await service.inboxPage({})).toEqual({ items: [], total: 0 });
    expect(await service.inboxCount()).toEqual({ count: 0 });
  });

  it('reminds the PM a fact_user step resolved to, and escalates it like any step', async () => {
    const pm = await newStaff();
    const { requestId } = await submit(pm);
    await approve(U.head, requestId, 1);
    vi.clearAllMocks();
    const sla = new ApprovalsSlaService(db, service, audit, notify, () => now);
    // Past the 72-hour escalation of step 2, which became active at `now`.
    const later = new Date(now.getTime() + 73 * 3_600_000);
    await sla.tick(later);
    const reminded = notify.notifyUser.mock.calls
      .map(([, n]) => n)
      .filter((n) => n.link === `/inbox/${requestId}`)
      .map((n) => n.userId);
    expect(reminded).toEqual([pm]);
    expect(notify.notifyRole).toHaveBeenCalledWith(
      expect.anything(),
      'founder',
      expect.objectContaining({ link: `/inbox/${requestId}` }),
    );
  });
});

describe('purchase_request keeps its own head rule', () => {
  it('lets an Operations Head without the grant decide a fallback step, as before', async () => {
    me = U.founder;
    grants = allGrants;
    const admin = new ApprovalsAdminService(db, audit, caller, () => now);
    await admin.createWorkflow({
      key: 'purchase_request',
      name: 'Head approval',
      spec: {
        documentType: 'purchase_request',
        steps: [
          {
            id: 'head',
            kind: 'department_head',
            fallbackRole: 'operations_head',
            reason: 'Head approves',
          },
        ],
        rules: [],
      },
    });
    me = U.mgmt;
    await admin.publish('purchase_request', 1, SKIP_LIVE_PUBLISHER_CHECK);
    service.registerSubject({ documentType: 'purchase_request', onDecided });
    // The head submits, so the step falls back to operations_head.
    const { requestId } = await withTx(db, scope, systemActor('test'), (tx) =>
      service.submit(tx, {
        documentType: 'purchase_request',
        documentId: randomUUID(),
        documentNumber: `PR-${randomUUID().slice(0, 8)}`,
        title: 'Chairs',
        snapshot: {},
        facts: { departmentId, isEmergency: false },
        requesterUserId: U.head,
        sodUserIds: [U.head],
      }),
    );
    expect((await stepsOf(requestId))[0]).toMatchObject({
      kind: 'department_head',
      userId: null,
      roleKey: 'operations_head',
    });
    grants = staffBase;
    me = U.stranger;
    await expect(service.get(requestId)).rejects.toMatchObject({ status: 404 });
    me = U.ops;
    expect((await service.inboxPage({})).items.map((i) => i.requestId)).toContain(requestId);
    expect((await service.get(requestId)).requestId).toBe(requestId);
    expect((await approve(U.ops, requestId, 1)).status).toBe('approved');
  });
});
