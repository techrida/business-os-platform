import 'reflect-metadata';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
  type RecordSignInBody,
  type SignInApp,
} from '@bos/contracts';
import {
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  userSignIns,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, UNAUDITED_WRITE, withTx } from '../../platform/db/tx';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { MySessionsService } from './my-sessions.service';
import { type IndexedSession, SessionDirectory } from './session-directory';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const REF_A = 'a'.repeat(64);
const REF_B = 'b'.repeat(64);
const REF_C = 'c'.repeat(64);
const CHROME_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

type Tenant = { tenantId: string; organizationId: string; idpOrgId: string };
type Person = { userId: string; zitadelUserId: string; principal: Principal };

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let tenant: Tenant;
let user1: Person;
let user2: Person;
let portalUser: Person;
let directory: FakeSessionDirectory;
let service: MySessionsService;

class FakeSessionDirectory extends SessionDirectory {
  readonly sessions = new Map<string, IndexedSession[]>();
  readonly seconds = new Map<string, number>();
  readonly revoked: Array<{ ref: string; seconds: number }> = [];
  readonly diagnosticPreferences: Array<{
    tenantId: string;
    userId: string;
    optIn: boolean;
    revision: string;
  }> = [];
  readonly diagnosticConsents: Array<{
    tenantId: string;
    userId: string;
    optIn: boolean;
  }> = [];
  failNext = false;

  liveSessions(zitadelUserId: string): Promise<IndexedSession[]> {
    this.failIfRequested();
    return Promise.resolve([...(this.sessions.get(zitadelUserId) ?? [])]);
  }

  secondsLeft(session: IndexedSession): Promise<number> {
    this.failIfRequested();
    return Promise.resolve(this.seconds.get(session.ref) ?? 0);
  }

  revoke(zitadelUserId: string, session: IndexedSession, seconds: number): Promise<void> {
    this.failIfRequested();
    this.revoked.push({ ref: session.ref, seconds });
    this.sessions.set(
      zitadelUserId,
      (this.sessions.get(zitadelUserId) ?? []).filter((item) => item.ref !== session.ref),
    );
    return Promise.resolve();
  }

  setDiagnosticPreference(input: {
    tenantId: string;
    userId: string;
    optIn: boolean;
    revision: string;
  }): Promise<boolean> {
    this.failIfRequested();
    this.diagnosticPreferences.push(input);
    return Promise.resolve(true);
  }

  refreshDiagnosticConsent(input: {
    tenantId: string;
    userId: string;
    optIn: boolean;
  }): Promise<boolean> {
    this.failIfRequested();
    this.diagnosticConsents.push(input);
    return Promise.resolve(true);
  }

  private failIfRequested(): void {
    if (!this.failNext) return;
    this.failNext = false;
    throw new Error('Valkey unavailable');
  }
}

function indexed(app: SignInApp, ref: string): IndexedSession {
  return { app, ref, member: `${app}:${ref}` };
}

function principalFor(
  userId: string,
  zitadelUserId: string,
  orgKind: Principal['orgKind'],
  idpOrgId: string,
  role: RoleKey,
  partyId: string | null = null,
): Principal {
  return {
    userId,
    zitadelUserId,
    tenantId: tenant.tenantId,
    organizationId: tenant.organizationId,
    orgKind,
    partyId,
    idpOrgId,
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>,
  };
}

async function personFor(
  userId: string,
  role: RoleKey,
  orgKind: 'staff' | 'customer' = 'staff',
  partyId: string | null = null,
  idpOrgId = tenant.idpOrgId,
): Promise<Person> {
  const { rows } = await ownerPool.query<{ zitadel_user_id: string }>(
    'SELECT zitadel_user_id FROM app.users WHERE id = $1',
    [userId],
  );
  const zitadelUserId = rows[0]?.zitadel_user_id ?? '';
  return {
    userId,
    zitadelUserId,
    principal: principalFor(userId, zitadelUserId, orgKind, idpOrgId, role, partyId),
  };
}

function asPerson<T>(person: Person, fn: () => Promise<T>): Promise<T> {
  const p = person.principal;
  return runWithRequestStore('it-c08-my-sessions', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

function outcome(call: Promise<unknown>): Promise<string> {
  return call.then(
    () => 'resolved',
    (error: unknown) =>
      error instanceof HttpException
        ? `${error.getStatus()} ${(error.getResponse() as { code?: string }).code ?? ''}`.trim()
        : String(error),
  );
}

async function insertSignIn(
  person: Person,
  sessionRef: string,
  at: Date,
  userAgent: string | null,
  app: SignInApp = 'workspace',
): Promise<void> {
  await withTx(
    db,
    { tenantId: tenant.tenantId, organizationId: tenant.organizationId },
    systemActor('C08 test'),
    (tx) =>
      tx.insert(userSignIns).values({
        tenantId: tenant.tenantId,
        userId: person.userId,
        app,
        at,
        ip: '203.0.113.10',
        userAgent,
        sessionRef,
      }),
    UNAUDITED_WRITE,
  );
}

async function audits(person: Person, action: string) {
  const { rows } = await ownerPool.query<{ actor_id: string; meta: unknown }>(
    `SELECT actor_id, meta FROM audit.audit_events
      WHERE entity_type = 'users' AND entity_id = $1 AND action = $2 ORDER BY seq`,
    [person.userId, action],
  );
  return rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  db = drizzle({ client: appPool });
  tenant = await createTenantWithEntity(appPool, { code: 'C08' });
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  const { userId: id1 } = await createStaffUser(appPool, tenant);
  const { userId: id2 } = await createStaffUser(appPool, tenant);
  user1 = await personFor(id1, 'sales');
  user2 = await personFor(id2, 'sales');
  const party = await createParty(appPool, { tenantId: tenant.tenantId, kind: 'customer' });
  const { userId: portalId } = await createPortalUser(appPool, {
    tenantId: tenant.tenantId,
    idpOrgId: party.idpOrgId,
  });
  portalUser = await personFor(
    portalId,
    'customer_user',
    'customer',
    party.partyId,
    party.idpOrgId,
  );
  directory = new FakeSessionDirectory();
  service = new MySessionsService(db, directory, new AuditService(db));
}, 180_000);

describe('list', () => {
  it("lists the caller's live sessions with the sign-in details, current first", async () => {
    const older = new Date('2026-12-10T10:00:00.000Z');
    const newer = new Date('2026-12-12T10:00:00.000Z');
    await insertSignIn(user1, REF_A, older, CHROME_WINDOWS);
    await insertSignIn(user1, REF_B, newer, CHROME_WINDOWS);
    directory.sessions.set(user1.zitadelUserId, [
      indexed('workspace', REF_A),
      indexed('workspace', REF_B),
      indexed('portal', REF_C),
    ]);

    await expect(asPerson(user1, () => service.list(REF_B))).resolves.toEqual([
      {
        ref: REF_B,
        app: 'workspace',
        browser: 'Chrome 131',
        system: 'Windows',
        ip: '203.0.113.10',
        startedAt: newer.toISOString(),
        lastSeenAt: null,
        current: true,
      },
      {
        ref: REF_A,
        app: 'workspace',
        browser: 'Chrome 131',
        system: 'Windows',
        ip: '203.0.113.10',
        startedAt: older.toISOString(),
        lastSeenAt: null,
        current: false,
      },
      {
        ref: REF_C,
        app: 'portal',
        browser: 'Unknown browser',
        system: 'Unknown system',
        ip: null,
        startedAt: null,
        lastSeenAt: null,
        current: false,
      },
    ]);
  });

  it("does not list another person's sessions", async () => {
    directory.sessions.set(user2.zitadelUserId, [indexed('workspace', REF_A)]);
    directory.sessions.set(portalUser.zitadelUserId, [indexed('portal', REF_B)]);

    await expect(asPerson(user1, () => service.list(undefined))).resolves.toEqual([]);
  });

  it('answers 503 on a directory failure and writes no audit row', async () => {
    directory.failNext = true;

    expect(await outcome(asPerson(user1, () => service.list(REF_A)))).toBe('503');
    expect(await audits(user1, 'session.revoked')).toEqual([]);
  });
});

describe('revoke one', () => {
  it('signs out one other session and audits it without the ref', async () => {
    directory.sessions.set(user1.zitadelUserId, [
      indexed('workspace', REF_A),
      indexed('workspace', REF_B),
    ]);
    directory.seconds.set(REF_B, 1200);

    await expect(asPerson(user1, () => service.revoke(REF_B, REF_A))).resolves.toBeUndefined();

    expect(directory.revoked).toEqual([{ ref: REF_B, seconds: 1200 }]);
    expect(directory.sessions.get(user1.zitadelUserId)).toEqual([indexed('workspace', REF_A)]);
    const [event] = await audits(user1, 'session.revoked');
    expect(event?.actor_id).toBe(user1.userId);
    expect(JSON.stringify(event)).not.toContain(REF_B);
  });

  it('refuses the current session, another person and a malformed ref', async () => {
    directory.sessions.set(user1.zitadelUserId, [indexed('workspace', REF_A)]);
    directory.sessions.set(user2.zitadelUserId, [indexed('workspace', REF_B)]);

    expect(await outcome(asPerson(user1, () => service.revoke(REF_A, REF_A)))).toBe(
      '409 cannot_revoke_current_session',
    );
    expect(await outcome(asPerson(user1, () => service.revoke(REF_B, REF_A)))).toBe(
      '404 not_found',
    );
    expect(await outcome(asPerson(user1, () => service.revoke('xyz', REF_A)))).toBe(
      '404 not_found',
    );
    expect(directory.revoked).toEqual([]);
  });
});

describe('revoke others', () => {
  it('signs out every other live session and keeps the current one', async () => {
    directory.sessions.set(user1.zitadelUserId, [
      indexed('workspace', REF_A),
      indexed('workspace', REF_B),
      indexed('portal', REF_C),
    ]);
    directory.seconds.set(REF_A, 600);
    directory.seconds.set(REF_B, 600);
    directory.seconds.set(REF_C, 0);

    await expect(asPerson(user1, () => service.revokeOthers(REF_A))).resolves.toEqual({
      revoked: 1,
    });

    expect(directory.revoked).toEqual([{ ref: REF_B, seconds: 600 }]);
    expect(directory.sessions.get(user1.zitadelUserId)).toEqual([
      indexed('workspace', REF_A),
      indexed('portal', REF_C),
    ]);
    const [event] = await audits(user1, 'session.others_revoked');
    expect(event?.actor_id).toBe(user1.userId);
    expect(event?.meta).toMatchObject({ revoked: 1 });
    expect(await outcome(asPerson(user1, () => service.revokeOthers(undefined)))).toBe(
      '400 bad_request',
    );
    expect(await audits(user1, 'session.others_revoked')).toHaveLength(1);
  });
});

describe('sign-ins', () => {
  it('records a sign-in and lists the newest 20 first for the caller only', async () => {
    await insertSignIn(user2, REF_C, new Date(Date.now() + 60_000), CHROME_WINDOWS);
    for (let index = 0; index < 20; index += 1) {
      await ownerPool.query(
        `INSERT INTO app.user_sign_ins
          (tenant_id, user_id, app, at, ip, user_agent, session_ref)
         VALUES ($1, $2, 'workspace', $3, '192.0.2.1', 'curl/8.0', $4)`,
        [tenant.tenantId, user1.userId, new Date(Date.now() - (20 - index) * 60_000), REF_A],
      );
    }
    const body: RecordSignInBody = {
      app: 'workspace',
      sessionRef: REF_B,
      ip: '198.51.100.25',
      userAgent: CHROME_WINDOWS,
    };

    await expect(asPerson(user1, () => service.recordSignIn(body))).resolves.toBeUndefined();
    expect(
      await outcome(asPerson(user1, () => service.recordSignIn({ ...body, app: 'mobile' }))),
    ).toBe('400 bad_request');
    const rows = await asPerson(user1, () => service.signIns());

    expect(rows).toHaveLength(20);
    expect(rows[0]).toMatchObject({
      app: 'workspace',
      browser: 'Chrome 131',
      system: 'Windows',
      ip: '198.51.100.25',
    });
    expect(Date.parse(rows[0]!.at)).toBeGreaterThan(Date.parse(rows[1]!.at));
    expect(rows.some((row) => row.ip === '192.0.2.1')).toBe(true);
    expect(rows.some((row) => row.ip === '203.0.113.10')).toBe(false);
  });
});
