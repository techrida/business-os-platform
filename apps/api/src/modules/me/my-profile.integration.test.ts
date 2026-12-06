// Integration tests of the caller's own profile (PROD-U34): GET /v1/me/profile and PUT /v1/me/profile/name on a real
// postgres (Testcontainers). Real: migrations, bos_app queries, readSetting, the users store row lock, AuditService.
// Fakes: ZITADEL (records calls, answers names) and the picture rule (ImagesService.ownPicture, covered in
// images.integration.test.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/me/my-profile.integration.test.ts
import 'reflect-metadata';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { randomUUID } from 'node:crypto';

import {
  createParty,
  createPortalUser,
  createStaffUser,
  createTenantWithEntity,
  organizations,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx } from '../../platform/db/tx';
import { SettingsService } from '../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { SqlUsersStore } from '../../platform/users/users.store';
import {
  type HumanName,
  type ZitadelAdminClient,
  ZitadelHttpError,
  ZitadelNotConfiguredError,
} from '../../platform/users/zitadel-admin.client';
import type { ImagesService } from '../images/images.service';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { MyProfileController } from './my-profile.controller';
import { MyProfileService } from './my-profile.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let service: MyProfileService;

type Tenant = { tenantId: string; organizationId: string; idpOrgId: string };
let t: Tenant;
let userId: string;
const ZITADEL_ID = 'zitadel-sub-1';

/** ZITADEL as far as the profile uses it. */
const zitadel = {
  name: null as HumanName | null,
  failRead: null as Error | null,
  failWrite: null as Error | null,
  writes: [] as Array<{ id: string; name: HumanName }>,
  /** The next write applies at once but answers only when this settles: a slow answer from ZITADEL. */
  holdNextAnswer: null as Promise<void> | null,
  getHumanName(id: string): Promise<HumanName | null> {
    if (this.failRead) return Promise.reject(this.failRead);
    return Promise.resolve(id === ZITADEL_ID ? this.name : null);
  },
  async updateHumanName(id: string, name: HumanName): Promise<void> {
    if (this.failWrite) throw this.failWrite;
    this.writes.push({ id, name });
    this.name = name;
    const hold = this.holdNextAnswer;
    this.holdNextAnswer = null;
    if (hold) await hold;
  },
};
const images = {
  ownPicture: vi.fn().mockResolvedValue({ documentId: null, rule: 'editable' }),
};

function staff(role: RoleKey = 'sales', orgKind: Principal['orgKind'] = 'staff'): Principal {
  return {
    userId,
    zitadelUserId: ZITADEL_ID,
    tenantId: t.tenantId,
    organizationId: t.organizationId,
    orgKind,
    partyId: null,
    idpOrgId: t.idpOrgId,
    roles: [role],
    departmentId: null,
    status: 'active',
    grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>,
  };
}

function asCaller<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
  return runWithRequestStore('it-my-profile', () => {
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

const failure = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (e: unknown) =>
      e instanceof HttpException
        ? `${e.getStatus()} ${(e.getResponse() as { code?: string }).code ?? ''}`.trim()
        : String(e),
  );

async function setSelfEdit(value: boolean, organizationId = t.organizationId): Promise<void> {
  await withTx(db, { ...t, organizationId }, systemActor('test'), (tx) =>
    new SettingsService(db).set(tx, 'users.self_profile_edit', value),
  );
}

async function setDisplayName(name: string): Promise<void> {
  await withTx(db, t, systemActor('test'), (tx) =>
    tx.execute(sql`UPDATE app.users SET display_name = ${name} WHERE id = ${userId}`),
  );
}

async function displayNameOf(id: string): Promise<string | null> {
  const { rows } = await ownerPool.query<{ display_name: string | null }>(
    'SELECT display_name FROM app.users WHERE id = $1',
    [id],
  );
  return rows[0]?.display_name ?? null;
}

async function nameAudits(id: string) {
  const { rows } = await ownerPool.query<{ actor_id: string; before: unknown; after: unknown }>(
    `SELECT actor_id, before, after FROM audit.audit_events
      WHERE entity_type = 'users' AND entity_id = $1 AND action = 'users.name_changed'`,
    [id],
  );
  return rows;
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appBypassUrl, max: 6 });
  db = drizzle({ client: appPool });
  t = await createTenantWithEntity(appPool, { code: 'MP' });
  service = new MyProfileService(
    db,
    zitadel as unknown as ZitadelAdminClient,
    new AuditService(db),
    images as unknown as ImagesService,
    new SqlUsersStore(db),
  );
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  ({ userId } = await createStaffUser(appPool, { ...t }));
  await setDisplayName('Rich Moneyworth');
  zitadel.name = { givenName: 'Rich', familyName: 'Moneyworth', displayName: 'Rich Moneyworth' };
  zitadel.failRead = null;
  zitadel.failWrite = null;
  zitadel.writes = [];
  images.ownPicture.mockClear();
  await setSelfEdit(true);
});

describe('GET /v1/me/profile', () => {
  it('answers the names from ZITADEL, the shown name, roles, the picture rule and canEditName', async () => {
    images.ownPicture.mockResolvedValueOnce({ documentId: null, rule: 'add_once' });
    await expect(asCaller(staff(), () => service.get())).resolves.toEqual({
      id: userId,
      givenName: 'Rich',
      familyName: 'Moneyworth',
      displayName: 'Rich Moneyworth',
      avatarDocumentId: null,
      roles: ['sales'],
      canEditName: true,
      picture: 'add_once',
    });
  });

  it('says the name is not editable while the setting is off', async () => {
    await setSelfEdit(false);
    await expect(asCaller(staff(), () => service.get())).resolves.toMatchObject({
      canEditName: false,
    });
  });

  it('splits the shown name (first word, the rest) when ZITADEL cannot answer', async () => {
    await setDisplayName('Rich  Van Moneyworth');
    for (const error of [
      new ZitadelNotConfiguredError(),
      new ZitadelHttpError('/x', 503, 'down'),
    ]) {
      zitadel.failRead = error;
      await expect(asCaller(staff(), () => service.get())).resolves.toMatchObject({
        givenName: 'Rich',
        familyName: 'Van Moneyworth',
      });
    }
    zitadel.failRead = null;
    zitadel.name = null;
    await expect(asCaller(staff(), () => service.get())).resolves.toMatchObject({
      givenName: 'Rich',
      familyName: 'Van Moneyworth',
    });
  });
});

describe('PUT /v1/me/profile/name', () => {
  it("writes ZITADEL first with the caller's own id, then the shown name here, audited as the caller", async () => {
    const profile = await asCaller(staff(), () =>
      service.updateName({ givenName: ' Penny ', familyName: 'Pincher' }),
    );

    expect(zitadel.writes).toEqual([
      {
        id: ZITADEL_ID,
        name: { givenName: 'Penny', familyName: 'Pincher', displayName: 'Penny Pincher' },
      },
    ]);
    expect(await displayNameOf(userId)).toBe('Penny Pincher');
    expect(await nameAudits(userId)).toEqual([
      {
        actor_id: userId,
        before: { displayName: 'Rich Moneyworth' },
        after: { displayName: 'Penny Pincher' },
      },
    ]);
    expect(profile).toMatchObject({
      givenName: 'Penny',
      familyName: 'Pincher',
      displayName: 'Penny Pincher',
      canEditName: true,
    });
  });

  it('is 403 profile_locked while the setting is off, and calls nobody', async () => {
    await setSelfEdit(false);
    expect(
      await failure(
        asCaller(staff(), () => service.updateName({ givenName: 'Penny', familyName: 'Pincher' })),
      ),
    ).toBe('403 profile_locked');
    expect(zitadel.writes).toEqual([]);
    expect(await displayNameOf(userId)).toBe('Rich Moneyworth');
  });

  it('is 400 for a bad body, before ZITADEL', async () => {
    for (const body of [
      {},
      { givenName: ' ', familyName: 'x' },
      { givenName: 'a'.repeat(150), familyName: 'b'.repeat(60) },
    ]) {
      expect(await failure(asCaller(staff(), () => service.updateName(body)))).toBe(
        '400 bad_request',
      );
    }
    expect(zitadel.writes).toEqual([]);
  });

  it('is 503 and changes nothing here when ZITADEL refuses or is not configured', async () => {
    for (const error of [
      new ZitadelNotConfiguredError(),
      new ZitadelHttpError('/x', 500, 'boom'),
    ]) {
      zitadel.failWrite = error;
      const result = await failure(
        asCaller(staff(), () => service.updateName({ givenName: 'Penny', familyName: 'Pincher' })),
      );
      expect(result).toMatch(/^503/);
    }
    expect(await displayNameOf(userId)).toBe('Rich Moneyworth');
    expect(await nameAudits(userId)).toEqual([]);
  });

  it('two saves at once end with the same name in ZITADEL and here', async () => {
    let answer!: () => void;
    zitadel.holdNextAnswer = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const first = asCaller(staff(), () =>
      service.updateName({ givenName: 'Penny', familyName: 'Pincher' }),
    );
    await vi.waitFor(() => expect(zitadel.writes).toHaveLength(1));
    const second = asCaller(staff(), () =>
      service.updateName({ givenName: 'Rich', familyName: 'Ledgerton' }),
    );
    setTimeout(answer, 300);
    await Promise.all([first, second]);
    expect(await displayNameOf(userId)).toBe(zitadel.name?.displayName);
  });

  it('answers the new name when the write here fails after ZITADEL took it, and logs "audit missing"', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const failingAudit = { record: () => Promise.reject(new Error('audit down')) };
    const withFailingAudit = new MyProfileService(
      db,
      zitadel as unknown as ZitadelAdminClient,
      failingAudit as unknown as AuditService,
      images as unknown as ImagesService,
      new SqlUsersStore(db),
    );
    const result = await asCaller(staff(), () =>
      withFailingAudit.updateName({ givenName: 'Penny', familyName: 'Pincher' }),
    );
    const lines = JSON.stringify(logged.mock.calls);
    logged.mockRestore();
    expect(result).toMatchObject({
      givenName: 'Penny',
      familyName: 'Pincher',
      displayName: 'Penny Pincher',
    });
    expect(zitadel.name?.displayName).toBe('Penny Pincher');
    expect(await displayNameOf(userId)).toBe('Rich Moneyworth');
    expect(lines).toContain('audit missing');
    expect(lines).toContain('users.name_changed');
    expect(lines).toContain(userId);
  });

  it('saving the same name again is a 200 with no new audit row', async () => {
    await asCaller(staff(), () =>
      service.updateName({ givenName: 'Rich', familyName: 'Moneyworth' }),
    );
    expect(await nameAudits(userId)).toEqual([]);
  });
});

describe('a portal caller (PROD-U45)', () => {
  /** A customer or vendor portal user of this tenant, signed in as ZITADEL_ID. */
  async function portalCaller(kind: 'customer' | 'vendor', role: RoleKey): Promise<Principal> {
    const party = await createParty(appPool, { tenantId: t.tenantId, kind });
    const { userId: id } = await createPortalUser(appPool, {
      tenantId: t.tenantId,
      idpOrgId: party.idpOrgId,
    });
    await withTx(db, t, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.users SET display_name = 'Penny Pincher' WHERE id = ${id}`),
    );
    zitadel.name = { givenName: 'Penny', familyName: 'Pincher', displayName: 'Penny Pincher' };
    return {
      ...staff(role, kind),
      userId: id,
      partyId: party.partyId,
      idpOrgId: party.idpOrgId,
    };
  }

  it.each([
    ['customer', 'customer_admin'],
    ['customer', 'customer_user'],
    ['vendor', 'vendor_user'],
  ] as const)('reads a %s caller (%s) its own profile with its portal role', async (kind, role) => {
    const p = await portalCaller(kind, role);
    await expect(asCaller(p, () => service.get())).resolves.toEqual({
      id: p.userId,
      givenName: 'Penny',
      familyName: 'Pincher',
      displayName: 'Penny Pincher',
      avatarDocumentId: null,
      roles: [role],
      canEditName: true,
      picture: 'editable',
    });
    const [caller] = images.ownPicture.mock.lastCall as [{ principal: Principal }];
    expect(caller.principal.userId).toBe(p.userId);
  });

  it.each([
    ['customer', 'customer_user'],
    ['vendor', 'vendor_user'],
  ] as const)(
    'saves a %s caller (%s) its own name in ZITADEL and here, audited as itself',
    async (kind, role) => {
      const p = await portalCaller(kind, role);
      await expect(
        asCaller(p, () => service.updateName({ givenName: 'Penny', familyName: 'Saver' })),
      ).resolves.toMatchObject({ id: p.userId, displayName: 'Penny Saver', roles: [role] });
      expect(zitadel.writes.map((w) => w.id)).toEqual([ZITADEL_ID]);
      expect(await displayNameOf(p.userId)).toBe('Penny Saver');
      expect(await nameAudits(p.userId)).toEqual([
        {
          actor_id: p.userId,
          before: { displayName: 'Penny Pincher' },
          after: { displayName: 'Penny Saver' },
        },
      ]);
      expect(await displayNameOf(userId)).toBe('Rich Moneyworth');
    },
  );

  it('is 403 profile_locked for a portal caller while the setting is off, and calls nobody', async () => {
    const p = await portalCaller('customer', 'customer_user');
    await setSelfEdit(false);
    await expect(asCaller(p, () => service.get())).resolves.toMatchObject({ canEditName: false });
    expect(
      await failure(
        asCaller(p, () => service.updateName({ givenName: 'Penny', familyName: 'Saver' })),
      ),
    ).toBe('403 profile_locked');
    expect(zitadel.writes).toEqual([]);
    expect(await displayNameOf(p.userId)).toBe('Penny Pincher');
  });
});

describe('users.self_profile_edit has one value per tenant (F4)', () => {
  it('off on the default entity locks the name for a caller acting in another entity where it is on', async () => {
    const second = randomUUID();
    await withTx(db, { ...t, organizationId: second }, systemActor('test'), (tx) =>
      tx.insert(organizations).values({
        id: second,
        tenantId: t.tenantId,
        organizationId: second,
        code: 'MP2',
        name: 'Second entity',
        legalName: 'Second entity',
      }),
    );
    await setSelfEdit(true, second);
    await setSelfEdit(false);
    const inSecond = { ...staff(), organizationId: second };
    await expect(asCaller(inSecond, () => service.get())).resolves.toMatchObject({
      canEditName: false,
    });
    expect(
      await failure(
        asCaller(inSecond, () => service.updateName({ givenName: 'Penny', familyName: 'Pincher' })),
      ),
    ).toBe('403 profile_locked');
    expect(zitadel.writes).toEqual([]);
  });
});

describe('profile_locked over HTTP, through the real error filter', () => {
  it('keeps the code instead of the plain forbidden', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [MyProfileController],
      providers: [{ provide: MyProfileService, useValue: service }],
    }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    app.use((_req: unknown, _res: unknown, next: () => void) => {
      const p = staff();
      runWithRequestStore('it-my-profile-http', () => {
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
        next();
      });
    });
    app.useGlobalFilters(new ErrorBodyFilter());
    await app.init();
    try {
      await setSelfEdit(false);
      const res = await request(app.getHttpServer() as Server)
        .put('/v1/me/profile/name')
        .send({ givenName: 'Penny', familyName: 'Pincher' });
      expect(`${res.status} ${(res.body as { error?: { code?: string } }).error?.code}`).toBe(
        '403 profile_locked',
      );
    } finally {
      await app.close();
    }
  });
});
