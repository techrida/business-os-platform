// The approval engine publishes approval.decided (unit X-S03, the worked example of EventsService): one event per
// decision, written in the deciding transaction, none for a step approval that does not finish the request, none
// again for a replayed action. Real Postgres (bos_app pool), the real ApprovalsService and EventsService; audit,
// notify, the directory and the caller are faked. Events are read back on the owner pool.
// Run: pnpm --filter @bos/api exec vitest run src/modules/approvals/approval-decided-event.integration.test.ts
import { randomUUID } from 'node:crypto';

import {
  PERMISSIONS,
  type ApprovalActionBody,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { SKIP_LIVE_PUBLISHER_CHECK } from '../../../test/support/second-person';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { ApprovalsAdminService } from './admin.service';
import type { Caller } from './ports';
import { ApprovalsService } from './requests.service';

const scope = { tenantId: '', organizationId: '' };
let staffIdpOrgId = '';
const U = { requester: '', acc: '', fin: '', mgmt: '', founder: '' };
const roles: Partial<Record<RoleKey, string[]>> = {};
const rolesOf = (id: string) =>
  (Object.keys(roles) as RoleKey[]).filter((r) => roles[r]?.includes(id) === true);
const grants = new Map<Permission, Scope>(PERMISSIONS.map((p) => [p, 'all']));
let me = '';
const now = new Date('2026-11-08T04:00:00Z');

const audit = { record: vi.fn(() => Promise.resolve(undefined)) };
const notify = {
  notifyUser: vi.fn(() => Promise.resolve(undefined)),
  notifyRole: vi.fn(() => Promise.resolve(undefined)),
};
const users = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn((id: string) => Promise.resolve(`${id}@bos.test`)),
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
const clock = () => now;
/** When true, the subject's onDecided throws: the decision and its event must both roll back. */
let failOnDecided = false;

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: Db;
let service: ApprovalsService;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 2 });
  db = drizzle({ client: appPool });

  const t = await createTenantWithEntity(ownerPool);
  Object.assign(scope, { tenantId: t.tenantId, organizationId: t.organizationId });
  staffIdpOrgId = t.idpOrgId;
  const mirror: Record<keyof typeof U, RoleKey[]> = {
    requester: [],
    acc: ['accountant'],
    fin: ['finance'],
    mgmt: ['management'],
    founder: ['founder'],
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
  roles.accountant = [U.acc];
  roles.finance = [U.fin];
  roles.management = [U.mgmt];
  roles.founder = [U.founder];

  service = new ApprovalsService(db, audit, notify, users, caller, clock);
  const admin = new ApprovalsAdminService(db, audit, caller, clock);
  service.registerSubject({
    documentType: 'test_memo',
    onDecided: () =>
      failOnDecided ? Promise.reject(new Error('subject down')) : Promise.resolve(undefined),
    link: (_tx, documentId) => `/memos/${documentId}`,
  });
  // Saved by the founder, published by management (a second person).
  me = U.founder;
  await admin.createWorkflow({
    key: 'test_memo',
    name: 'Test memo',
    spec: {
      documentType: 'test_memo',
      steps: [
        { id: 'accountant', kind: 'role', role: 'accountant', reason: 'Accountant checks' },
        { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance approves' },
      ],
    },
  });
  me = U.mgmt;
  await admin.publish('test_memo', 1, SKIP_LIVE_PUBLISHER_CHECK);
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

async function submit() {
  const documentId = randomUUID();
  const { requestId } = await withTx(db, scope, systemActor('test'), (tx) =>
    service.submit(tx, {
      documentType: 'test_memo',
      documentId,
      documentNumber: 'MEMO-2082/83-00001',
      title: 'Office chairs',
      snapshot: { title: 'Office chairs', amount: '50000.00', currency: 'NPR' },
      facts: { amountNpr: '50000.00' },
      requesterUserId: U.requester,
      sodUserIds: [U.requester],
    }),
  );
  return { requestId, documentId };
}

const act = (as: string, requestId: string, body: ApprovalActionBody, key = randomUUID()) => {
  me = as;
  return service.act(requestId, body, key);
};

async function eventsFor(requestId: string) {
  const result = await ownerPool.query<Record<string, unknown>>(
    'SELECT * FROM app.domain_events WHERE entity_id = $1 ORDER BY occurred_at',
    [requestId],
  );
  return result.rows;
}

describe('approval.decided', () => {
  it('a rejection publishes approval.decided once, in the deciding transaction', async () => {
    const { requestId, documentId } = await submit();
    await act(U.acc, requestId, { action: 'reject', comment: 'No budget', expectedVersion: 1 });
    const rows = await eventsFor(requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'approval.decided',
      type_version: 1,
      entity_type: 'approval_request',
      actor_kind: 'user',
      actor_id: U.acc,
      correlation_id: 'test-corr',
      tenant_id: scope.tenantId,
      organization_id: scope.organizationId,
    });
    expect(rows[0]?.payload).toEqual({
      requestId,
      documentType: 'test_memo',
      documentId,
      outcome: 'rejected',
    });
  });

  it('a step approval that does not finish the request publishes nothing; the final approval publishes approved', async () => {
    const { requestId } = await submit();
    await act(U.acc, requestId, { action: 'approve', expectedVersion: 1 });
    expect(await eventsFor(requestId)).toEqual([]);
    await act(U.fin, requestId, { action: 'approve', expectedVersion: 2 });
    const rows = await eventsFor(requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({ outcome: 'approved' });
  });

  it('a replay with the same key publishes no second event', async () => {
    const { requestId } = await submit();
    const key = randomUUID();
    const body = { action: 'reject', comment: 'No budget', expectedVersion: 1 } as const;
    await act(U.acc, requestId, body, key);
    await act(U.acc, requestId, body, key);
    expect(await eventsFor(requestId)).toHaveLength(1);
  });

  it('a decision whose subject fails rolls back with its event', async () => {
    const { requestId } = await submit();
    failOnDecided = true;
    try {
      await expect(
        act(U.acc, requestId, { action: 'reject', comment: 'No budget', expectedVersion: 1 }),
      ).rejects.toThrow('subject down');
    } finally {
      failOnDecided = false;
    }
    expect(await eventsFor(requestId)).toEqual([]);
    const request = await ownerPool.query<{ status: string; version: number }>(
      'SELECT status, version FROM app.approval_requests WHERE id = $1',
      [requestId],
    );
    expect(request.rows).toEqual([{ status: 'pending', version: 1 }]);
  });
});
