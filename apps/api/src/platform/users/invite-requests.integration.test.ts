// Integration test of InviteRequestsService against real Postgres (migrations, bos_app queries, RoleCache, UsersStore,
// NotifyService). It checks the permission-escalation decision, the pending row and approver notifications, approval
// through a fake ZITADEL that sends the invite outside any transaction, employee linking, rejection and cancellation.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type RoleKey } from '@bos/contracts';
import { createStaffUser, createTenantWithEntity, employees } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Queue } from 'bullmq';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../audit/audit.service';
import { RoleCache } from '../authz/role-cache';
import type { Db } from '../db/db.module';
import { type Actor, systemActor, type TxScope, withTx } from '../db/tx';
import type { CoreConfig } from '../config/config';
import { NotifyService } from '../notify/notify.service';
import { InviteRequestsService } from './invite-requests.service';
import { UserMirror } from './user-mirror';
import { type UsersSyncData } from './users.constants';
import { FakeSignOutMarks, fakeQueue } from './users.fakes';
import { UsersService } from './users.service';
import { SqlUsersStore } from './users.store';
import {
  type CreateHumanInput,
  type ZitadelAdminClient,
  type ZitadelUser,
  type ZitadelUserPage,
} from './zitadel-admin.client';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

class FakeZitadel {
  users = new Map<string, ZitadelUser>();
  grants = new Map<string, RoleKey[]>();
  inviteCodes: string[] = [];
  private seq = 0;

  createHuman(orgId: string, input: CreateHumanInput): Promise<string> {
    this.seq += 1;
    const id = `z-invite-${this.seq}`;
    this.users.set(id, {
      id,
      orgId,
      email: input.email,
      displayName: `${input.givenName} ${input.familyName}`,
      status: 'invited',
      createdAt: null,
    });
    return Promise.resolve(id);
  }
  setGrants(userId: string, _orgId: string, roles: readonly RoleKey[]): Promise<void> {
    this.grants.set(userId, [...roles]);
    return Promise.resolve();
  }
  sendInviteCode(userId: string): Promise<void> {
    this.inviteCodes.push(userId);
    return Promise.resolve();
  }
  listUsers(): Promise<ZitadelUserPage> {
    return Promise.resolve({ users: [...this.users.values()], nextCursor: null });
  }
  getUser(id: string): Promise<ZitadelUser | null> {
    return Promise.resolve(this.users.get(id) ?? null);
  }
  listGrants(userId: string): Promise<RoleKey[]> {
    return Promise.resolve([...(this.grants.get(userId) ?? [])]);
  }
}

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let service: InviteRequestsService;
let scope: TxScope;
let founderId = '';
let managerId = '';
let hrUser: { userId: string };
const founder = (): Actor => ({ kind: 'user', id: founderId, correlationId: randomUUID() });
const manager = (): Actor => ({ kind: 'user', id: managerId, correlationId: randomUUID() });
const other = (): Actor => ({ kind: 'user', id: hrUser.userId, correlationId: randomUUID() });

async function insertEmployee(employeeNo: string): Promise<string> {
  return withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(employees)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        employeeNo,
        legalName: 'Invite Target',
        employmentType: 'permanent',
        createdBy: managerId,
      })
      .returning({ id: employees.id });
    return row!.id;
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  db = drizzle({ client: appPool });
  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  founderId = (
    await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['founder'],
    })
  ).userId;
  managerId = (
    await createStaffUser(appPool, {
      ...scope,
      idpOrgId: tenant.idpOrgId,
      roleKeys: ['management'],
    })
  ).userId;
  hrUser = await createStaffUser(appPool, {
    ...scope,
    idpOrgId: tenant.idpOrgId,
    roleKeys: ['hr'],
  });

  await withTx(db, scope, systemActor('test'), async (tx) => {
    for (const permission of PERMISSIONS) {
      await tx.execute(sql`
        INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope)
        VALUES (${scope.tenantId}, 'founder', ${permission}, 'all')`);
    }
    for (const permission of ['admin.users.invite', 'admin.roles.write']) {
      await tx.execute(sql`
        INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope)
        VALUES (${scope.tenantId}, 'management', ${permission}, 'all')`);
    }
    await tx.execute(sql`
      INSERT INTO app.role_permissions (tenant_id, role_key, permission, scope)
      VALUES (${scope.tenantId}, 'hr', 'employee.write', 'all')`);
  });

  const zitadel = new FakeZitadel();
  const client = zitadel as unknown as ZitadelAdminClient;
  const store = new SqlUsersStore(db);
  const roleCache = new RoleCache(db);
  const audit = new AuditService(db);
  const signOuts = new FakeSignOutMarks();
  const mirror = new UserMirror(
    db,
    store,
    client,
    fakeQueue() as unknown as Queue<UsersSyncData>,
    signOuts,
  );
  const users = new UsersService(mirror, store, client, db, audit, signOuts);
  const notify = new NotifyService(
    db,
    {
      WORKSPACE_PUBLIC_URL: 'https://workspace.example.com',
      PORTAL_PUBLIC_URL: 'https://portal.example.com',
    } as CoreConfig,
    users,
    fakeQueue() as unknown as Queue,
  );
  service = new InviteRequestsService(db, store, roleCache, users, notify, audit);
});

afterAll(async () => {
  await ownerPool?.end().catch(() => undefined);
  await appPool?.end().catch(() => undefined);
  await testDb?.drop();
});

describe('invite requests with permission escalation', () => {
  it('queues an invite that exceeds the caller, notifies the founder, and approval sends and links the employee', async () => {
    const employeeId = await insertEmployee('E-0201');
    const queued = await service.request(scope, manager(), {
      employeeId,
      email: 'queued@example.test',
      givenName: 'Queued',
      familyName: 'Invite',
      roles: ['hr'],
    });
    expect(queued.status).toBe('pending_approval');
    if (queued.status !== 'pending_approval') return;
    expect(queued.request).toMatchObject({
      status: 'pending_approval',
      employeeId,
      requestedBy: managerId,
      canApprove: false,
      canCancel: true,
    });
    const requestId = queued.request.id;

    const notified = await ownerPool.query<{ user_id: string }>(
      `SELECT user_id FROM app.notifications
        WHERE tenant_id = $1 AND dedupe_key = $2 ORDER BY user_id`,
      [scope.tenantId, `users.invite_approval_needed:${requestId}`],
    );
    expect(notified.rows.map((r) => r.user_id)).toEqual([founderId]);
    const outbox = await ownerPool.query<{ template: string }>(
      `SELECT template FROM app.outbox WHERE tenant_id = $1 AND template = 'users.invite_approval_needed'`,
      [scope.tenantId],
    );
    expect(outbox.rows.length).toBe(1);

    const approved = await service.approve(scope, founder(), requestId);
    expect(approved.status).toBe('sent');
    const userId = approved.user?.userId;
    expect(userId).toBeDefined();

    const row = await ownerPool.query<{
      status: string;
      decided_by: string;
      resulting_user_id: string;
      rejection_reason: string | null;
    }>(
      `SELECT status, decided_by, resulting_user_id, rejection_reason
         FROM app.user_invite_requests WHERE id = $1`,
      [requestId],
    );
    expect(row.rows[0]).toEqual({
      status: 'sent',
      decided_by: founderId,
      resulting_user_id: userId,
      rejection_reason: null,
    });
    const linked = await ownerPool.query<{ user_id: string | null }>(
      `SELECT user_id FROM app.employees WHERE id = $1`,
      [employeeId],
    );
    expect(linked.rows[0]?.user_id).toBe(userId);
    const decided = await ownerPool.query<{ template: string }>(
      `SELECT template FROM app.outbox WHERE tenant_id = $1 AND template = 'users.invite_approval_decided'`,
      [scope.tenantId],
    );
    expect(decided.rows.length).toBe(1);

    const visible = await service.list(scope, founder(), { limit: 100 });
    expect(visible.items.map((item) => item.id)).toContain(requestId);
  });

  it('rejects with a reason and notifies the requester; the requester can cancel a pending request', async () => {
    const employeeId = await insertEmployee('E-0202');
    const queued = await service.request(scope, manager(), {
      employeeId,
      email: 'reject@example.test',
      givenName: 'Reject',
      familyName: 'Invite',
      roles: ['hr'],
    });
    if (queued.status !== 'pending_approval') throw new Error('expected pending');
    const rejected = await service.reject(scope, founder(), queued.request.id, {
      reason: 'Role is too broad',
    });
    expect(rejected.status).toBe('rejected');
    expect(rejected.request).toMatchObject({
      status: 'rejected',
      rejectionReason: 'Role is too broad',
      decidedBy: founderId,
    });

    const second = await service.request(scope, manager(), {
      employeeId,
      email: 'cancel@example.test',
      givenName: 'Cancel',
      familyName: 'Invite',
      roles: ['hr'],
    });
    if (second.status !== 'pending_approval') throw new Error('expected pending');
    const cancelled = await service.cancel(scope, manager(), second.request.id);
    expect(cancelled.request.status).toBe('cancelled');
  });

  it('sends immediately when the caller holds every requested grant and links the employee', async () => {
    const employeeId = await insertEmployee('E-0203');
    const sent = await service.request(scope, founder(), {
      employeeId,
      email: 'direct@example.test',
      givenName: 'Direct',
      familyName: 'Invite',
      roles: ['hr'],
    });
    expect(sent.status).toBe('sent');
    if (sent.status !== 'sent') return;
    const linked = await ownerPool.query<{ user_id: string | null }>(
      `SELECT user_id FROM app.employees WHERE id = $1`,
      [employeeId],
    );
    expect(linked.rows[0]?.user_id).toBe(sent.user.userId);
  });

  it('denies a caller without the live invite permission', async () => {
    const employeeId = await insertEmployee('E-0204');
    await expect(
      service.request(scope, other(), {
        employeeId,
        email: 'denied@example.test',
        givenName: 'Denied',
        familyName: 'Invite',
        roles: ['hr'],
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
