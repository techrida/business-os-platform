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
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 4 });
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

const setHead = (userId: string | null) =>
  withTx(db, scope, systemActor('test-seed'), (tx) =>
    tx.execute(sql`UPDATE app.departments SET head_user_id = ${userId} WHERE id = ${departmentId}`),
  );

const setStatus = (userId: string, status: 'active' | 'inactive') =>
  withTx(db, scope, systemActor('test-seed'), (tx) =>
    tx.execute(sql`UPDATE app.users SET status = ${status} WHERE id = ${userId}`),
  );

const freshStaff = async () =>
  (
    await createStaffUser(ownerPool, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      idpOrgId: staffIdpOrgId,
    })
  ).userId;

const targets = async (requestId: string) =>
  (await stepsOf(requestId)).map((s) => [s.seq, s.kind, s.userId, s.roleKey, s.status]);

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

describe('the inbox keys an escalated fact_user step without the request', () => {
  // Every escalated stage 2 of this workflow is (version, seq 2, fact_user, operations_head, no user): one inbox
  // key across requests, with no separation-of-duties list. The per-request SQL must still apply both rules.
  const ESCALATED = [2, 'fact_user', null, 'operations_head', 'active'];
  const stage2 = async (requestId: string) => (await targets(requestId))[1];
  const secondOpsHead = async () => {
    const { userId } = await createStaffUser(ownerPool, {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      idpOrgId: staffIdpOrgId,
      roleKeys: ['operations_head'],
    });
    roles.operations_head = [U.ops, userId];
    return userId;
  };
  const submitAs = (requester: string, pm: string) =>
    withTx(db, scope, systemActor('test'), (tx) =>
      service.submit(tx, {
        documentType: DOCUMENT_TYPE,
        documentId: randomUUID(),
        documentNumber: `TS-${randomUUID().slice(0, 8)}`,
        title: 'Eight hours on the rollout',
        snapshot: { hours: '8.00' },
        facts: { departmentId, projectManagerUserId: pm },
        requesterUserId: requester,
        sodUserIds: [requester],
      }),
    );
  /** The inbox of `userId` without approvals.requests.act: its request ids, and the count beside them. */
  const inboxOf = async (userId: string) => {
    me = userId;
    grants = staffBase;
    const page = await service.inboxPage({});
    const ids = page.items.map((i) => i.requestId);
    expect(page.total).toBe(ids.length);
    expect((await service.inboxCount()).count).toBe(ids.length);
    return ids;
  };

  it('keeps stage 2 from the Operations Head who decided stage 1, on that request only', async () => {
    const opsB = await secondOpsHead();
    // No head, and the submitter is the PM: both stages escalate to operations_head.
    await setHead(null);
    try {
      const byOps = (await submit(U.submitter)).requestId;
      const byOpsB = (await submit(U.submitter)).requestId;
      expect(await targets(byOps)).toEqual([
        [1, 'department_head', null, 'operations_head', 'active'],
        [2, 'fact_user', null, 'operations_head', 'waiting'],
      ]);
      await approve(U.ops, byOps, 1);
      await approve(opsB, byOpsB, 1);
      expect(await stage2(byOps)).toEqual(ESCALATED);
      expect(await stage2(byOpsB)).toEqual(ESCALATED);

      const opsInbox = await inboxOf(U.ops);
      expect(opsInbox).not.toContain(byOps);
      expect(opsInbox).toContain(byOpsB);
      const opsBInbox = await inboxOf(opsB);
      expect(opsBInbox).toContain(byOps);
      expect(opsBInbox).not.toContain(byOpsB);
    } finally {
      await setHead(U.head);
    }
  });

  it('keeps a request from the Operations Head who submitted it, but not one that shares its key', async () => {
    const opsB = await secondOpsHead();
    // opsB submits and is named PM (both in SoD), so stage 2 escalates; the other request escalates too.
    const own = (await submitAs(opsB, opsB)).requestId;
    const other = (await submitAs(U.submitter, U.submitter)).requestId;
    await approve(U.head, own, 1);
    await approve(U.head, other, 1);
    expect(await stage2(own)).toEqual(ESCALATED);
    expect(await stage2(other)).toEqual(ESCALATED);

    const opsBInbox = await inboxOf(opsB);
    expect(opsBInbox).not.toContain(own);
    expect(opsBInbox).toContain(other);
    const opsInbox = await inboxOf(U.ops);
    expect(opsInbox).toContain(own);
    expect(opsInbox).toContain(other);
  });
});

describe('fact_user steps a rule adds', () => {
  // A role step, and a rule that adds a reviewer named in the facts when the day is longer than ten hours.
  const RULED = 'fact_user_rule_test';
  const submitRuled = (facts: Record<string, unknown>) =>
    withTx(db, scope, systemActor('test'), (tx) =>
      service.submit(tx, {
        documentType: RULED,
        documentId: randomUUID(),
        documentNumber: `FR-${randomUUID().slice(0, 8)}`,
        title: 'A reviewed day',
        snapshot: {},
        facts,
        requesterUserId: U.submitter,
        sodUserIds: [U.submitter],
      }),
    );
  /** Runs `work` and returns it with every id the directory asked activeUserIds about meanwhile. */
  const asked = async <T>(work: () => Promise<T>): Promise<{ result: T; ids: string[] }> => {
    const spy = vi.spyOn(service, 'activeUserIds');
    try {
      const result = await work();
      return { result, ids: spy.mock.calls.flatMap(([, , ids]) => [...ids]) };
    } finally {
      spy.mockRestore();
    }
  };
  const previewOf = (facts: Record<string, unknown>) =>
    service
      .preview(scope, RULED, facts, [U.submitter])
      .then((p) => p.steps.map((s) => [s.seq, s.userId ?? s.roleKey]));

  beforeAll(async () => {
    me = U.founder;
    const admin = new ApprovalsAdminService(db, audit, caller, () => now);
    await admin.createWorkflow({
      key: RULED,
      name: 'Rule-added reviewer',
      spec: {
        documentType: RULED,
        steps: [{ id: 'manager', kind: 'role', role: 'management', reason: 'Management' }],
        rules: [
          {
            id: 'long_day',
            when: { field: 'hours', op: 'gt', value: 10 },
            add: {
              id: 'reviewer',
              kind: 'fact_user',
              fact: 'reviewerUserId',
              fallbackRoles: ['operations_head'],
              reason: 'Reviewer',
            },
            position: 'end',
            reason: 'More than ten hours',
          },
        ],
      },
    });
    me = U.mgmt;
    await admin.publish(RULED, 1, SKIP_LIVE_PUBLISHER_CHECK);
    service.registerSubject({ documentType: RULED, onDecided, onStepDecided });
  });

  it('asks about nobody for a rule that did not fire, in preview and submit', async () => {
    const facts = { hours: '8', reviewerUserId: U.pm };
    const preview = await asked(() => previewOf(facts));
    expect(preview.result).toEqual([[1, 'management']]);
    expect(preview.ids).not.toContain(U.pm);
    const submitted = await asked(() => submitRuled(facts));
    expect(await targets(submitted.result.requestId)).toEqual([
      [1, 'role', null, 'management', 'active'],
    ]);
    expect(submitted.ids).not.toContain(U.pm);
  });

  it.each([
    ['lowercase', (id: string) => id],
    ['uppercase', (id: string) => id.toUpperCase()],
  ])('asks about the %s reviewer a fired rule names, and routes to them', async (_label, cased) => {
    const facts = { hours: '12', reviewerUserId: cased(U.pm) };
    const preview = await asked(() => previewOf(facts));
    expect(preview.result).toEqual([
      [1, 'management'],
      [2, U.pm],
    ]);
    expect(preview.ids).toContain(U.pm);
    const submitted = await asked(() => submitRuled(facts));
    expect(await targets(submitted.result.requestId)).toEqual([
      [1, 'role', null, 'management', 'active'],
      [2, 'fact_user', U.pm, null, 'waiting'],
    ]);
    expect(submitted.ids).toContain(U.pm);
  });

  it('escalates a fired rule whose reviewer fact is no uuid, without asking about it', async () => {
    const facts = { hours: '12', reviewerUserId: '8.00' };
    const preview = await asked(() => previewOf(facts));
    expect(preview.result).toEqual([
      [1, 'management'],
      [2, 'operations_head'],
    ]);
    expect(preview.ids).not.toContain('8.00');
    const submitted = await asked(() => submitRuled(facts));
    expect(await targets(submitted.result.requestId)).toEqual([
      [1, 'role', null, 'management', 'active'],
      [2, 'fact_user', null, 'operations_head', 'waiting'],
    ]);
    expect(submitted.ids).not.toContain('8.00');
  });

  it('refuses a condition fact that is no number with 400, in preview and submit', async () => {
    const facts = { hours: 'a long day', reviewerUserId: U.pm };
    const refused = { status: 400, message: expect.stringContaining('hours') as unknown };
    await expect(previewOf(facts)).rejects.toMatchObject(refused);
    await expect(submitRuled(facts)).rejects.toMatchObject(refused);
  });
});

describe('fallbackRoles routing against today’s directory', () => {
  it('keeps the PM on step 2 at reroute when they became head after the Operations Head decided step 1', async () => {
    const pm = await freshStaff();
    await setHead(null);
    try {
      const { requestId } = await submit(pm);
      expect(await targets(requestId)).toEqual([
        [1, 'department_head', null, 'operations_head', 'active'],
        [2, 'fact_user', pm, null, 'waiting'],
      ]);
      await approve(U.ops, requestId, 1);
      await setHead(pm);
      me = U.founder;
      await service.reroute(requestId);
      // Step 1 now resolves to the new head, but the Operations Head decided it: the PM keeps step 2.
      expect((await stepsOf(requestId))[1]).toMatchObject({
        kind: 'fact_user',
        userId: pm,
        roleKey: null,
        status: 'active',
      });
    } finally {
      await setHead(U.head);
    }
  });

  it.each([
    ['a decimal', '8.00'],
    ['a word', 'nobody'],
  ])(
    'escalates a Project Manager fact that is %s, in preview and submit',
    async (_label, value) => {
      const facts = { departmentId, projectManagerUserId: value };
      const preview = await service.preview(scope, DOCUMENT_TYPE, facts, [U.submitter]);
      expect(preview.steps.map((s) => [s.seq, s.userId ?? s.roleKey])).toEqual([
        [1, U.head],
        [2, 'operations_head'],
      ]);
      const { requestId } = await submit(value);
      expect(await targets(requestId)).toEqual([
        [1, 'department_head', U.head, null, 'active'],
        [2, 'fact_user', null, 'operations_head', 'waiting'],
      ]);
    },
  );

  it('escalates a malformed Project Manager fact when the department has no head either', async () => {
    await setHead(null);
    try {
      const facts = { departmentId, projectManagerUserId: '8.00' };
      const preview = await service.preview(scope, DOCUMENT_TYPE, facts, [U.submitter]);
      expect(preview.steps.map((s) => [s.seq, s.userId ?? s.roleKey])).toEqual([
        [1, 'operations_head'],
        [2, 'management'],
      ]);
      const { requestId } = await submit('8.00');
      expect(await targets(requestId)).toEqual([
        [1, 'department_head', null, 'operations_head', 'active'],
        [2, 'fact_user', null, 'management', 'waiting'],
      ]);
    } finally {
      await setHead(U.head);
    }
  });

  it('names the step selected-<seq> when a legacy explicit route has more steps than the spec', async () => {
    // An explicit route stored before the routing marker existed: three named steps, read through the
    // frozen one-step spec. Step 2 is not final and has no spec step at its seq.
    const LEGACY = 'legacy_explicit_test';
    me = U.founder;
    const admin = new ApprovalsAdminService(db, audit, caller, () => now);
    await admin.createWorkflow({
      key: LEGACY,
      name: 'Legacy explicit route',
      spec: {
        documentType: LEGACY,
        steps: [{ id: 'only', kind: 'role', role: 'management', reason: 'Management' }],
        rules: [],
      },
    });
    me = U.mgmt;
    await admin.publish(LEGACY, 1, SKIP_LIVE_PUBLISHER_CHECK);
    service.registerSubject({ documentType: LEGACY, onDecided, onStepDecided });
    const { requestId } = await withTx(db, scope, systemActor('test'), (tx) =>
      service.submit(tx, {
        documentType: LEGACY,
        documentId: randomUUID(),
        documentNumber: `LX-${randomUUID().slice(0, 8)}`,
        title: 'Legacy explicit route',
        snapshot: {},
        facts: {},
        requesterUserId: U.submitter,
        sodUserIds: [U.submitter],
        explicitSteps: [U.head, U.pm, U.ops].map((userId) => ({ userId, reason: 'Signer' })),
      }),
    );
    // Stored as it was before the marker: no marker, and already on step 2 (step 1 decided back then). Read
    // through the one-step spec today, deciding step 1 would block the request before step 2 could start.
    await withTx(db, scope, systemActor('test-seed'), async (tx) => {
      await tx.execute(
        sql`UPDATE app.approval_requests SET facts = facts - 'routing', current_seq = 2 WHERE id = ${requestId}`,
      );
      await tx.execute(sql`UPDATE app.approval_steps
        SET status = 'approved', decided_by = ${U.head}, decided_at = ${now.toISOString()}::timestamptz
        WHERE request_id = ${requestId} AND seq = 1`);
      await tx.execute(sql`UPDATE app.approval_steps
        SET status = 'active', activated_at = ${now.toISOString()}::timestamptz
        WHERE request_id = ${requestId} AND seq = 2`);
    });
    await approve(U.pm, requestId, 1);
    expect(onStepDecided).toHaveBeenCalledTimes(1);
    expect(onStepDecided.mock.calls[0]![2]).toMatchObject({ seq: 2, stepKey: 'selected-2' });
  });
});

describe('the timesheet_entry workflow keeps its two-stage shape', () => {
  const TIMESHEET = 'timesheet_entry';
  const lineManager = {
    id: 'line_manager',
    kind: 'department_head',
    fallbackRoles: ['operations_head', 'management'],
    reason: 'Line manager approval',
  };
  const projectManager = {
    id: 'project_manager',
    kind: 'fact_user',
    fact: 'projectManagerUserId',
    fallbackRoles: ['operations_head', 'management'],
    reason: 'Project Manager approval',
  };
  const valid = {
    documentType: TIMESHEET,
    steps: [lineManager, projectManager],
    rules: [],
    distinctApprovers: true,
    sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'operations_head' } },
  };
  const swapped = { ...valid, steps: [projectManager, lineManager] };
  const oneStep = { ...valid, steps: [lineManager] };
  const thirdStep = {
    ...valid,
    rules: [
      {
        when: { field: 'hours', op: 'gt', value: 10 },
        id: 'long_day',
        add: { id: 'founder', kind: 'role', role: 'founder', reason: 'Long day' },
        position: 'end',
        reason: 'More than ten hours',
      },
    ],
  };
  const refusedShape = {
    status: 400,
    message: expect.stringMatching(/timesheet entry workflow/i) as unknown,
  };
  let admin: ApprovalsAdminService;

  beforeAll(async () => {
    admin = new ApprovalsAdminService(db, audit, caller, () => now);
    me = U.founder;
    await admin.createWorkflow({ key: TIMESHEET, name: 'Timesheet entry', spec: valid });
  });

  it('refuses to create the workflow with a swapped route', async () => {
    me = U.founder;
    await expect(
      admin.createWorkflow({ key: `${TIMESHEET}_2`, name: 'Timesheet entry', spec: swapped }),
    ).rejects.toMatchObject(refusedShape);
  });

  it.each([
    ['a swapped route', swapped],
    ['a one-step route', oneStep],
    ['a rule that adds a third step', thirdStep],
    ['distinctApprovers off', { ...valid, distinctApprovers: false }],
  ])('refuses a new version with %s', async (_label, spec) => {
    me = U.founder;
    await expect(admin.addVersion(TIMESHEET, spec)).rejects.toMatchObject(refusedShape);
  });

  it('accepts new reasons, fallback roles and SLA', async () => {
    me = U.founder;
    const edited = {
      ...valid,
      steps: [
        { ...lineManager, fallbackRoles: ['management'], reason: 'Your line manager' },
        { ...projectManager, fallbackRoles: ['finance', 'management'], reason: 'Your PM' },
      ],
      sla: { remindAfterHours: 8, escalateAfterHours: 48, escalateTo: { role: 'management' } },
    };
    await expect(admin.addVersion(TIMESHEET, edited)).resolves.toMatchObject({ status: 'draft' });
  });

  it('refuses to publish a stored draft of another shape', async () => {
    const [version] = await withTx(db, scope, systemActor('test-seed'), (tx) =>
      tx.execute<{ version: number }>(sql`
        INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, status, spec, created_by)
        SELECT d.tenant_id, d.organization_id, d.id,
          (SELECT max(v.version) + 1 FROM app.workflow_versions v WHERE v.definition_id = d.id),
          'draft', ${JSON.stringify(swapped)}::jsonb, ${U.founder}
        FROM app.workflow_definitions d WHERE d.key = ${TIMESHEET}
        RETURNING version`),
    ).then((r) => r.rows);
    me = U.mgmt;
    await expect(
      admin.publish(TIMESHEET, version!.version, SKIP_LIVE_PUBLISHER_CHECK),
    ).rejects.toMatchObject(refusedShape);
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
