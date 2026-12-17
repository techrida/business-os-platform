// Integration tests of the caller's own sign-in methods (PROD-U34): GET /v1/me/security and the password,
// authenticator app, security key and passkey changes, on a real postgres (Testcontainers). Real: migrations, bos_app
// queries, the users store, the per-person change record in ops.sync_cursors, AuditService. Fake: ZITADEL
// (FakeZitadel), whose lists can lag behind its writes the way ZITADEL's read side does for a few seconds (bos-u34
// spike S1). Step-up is the controller's job (my-security.controller.test.ts).
// Run: pnpm --filter @bos/api exec vitest run src/modules/me/my-security.integration.test.ts
import 'reflect-metadata';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { createParty, createPortalUser, createStaffUser, createTenantWithEntity } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException, type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import request from 'supertest';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import type { AppConfig } from '../../platform/config/config';
import type { Db } from '../../platform/db/db.module';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { emptySignInMethods, FakeZitadel } from '../../platform/users/users.fakes';
import { SqlUsersStore } from '../../platform/users/users.store';
import { ZITADEL_ENDPOINTS, ZitadelHttpError } from '../../platform/users/zitadel-admin.client';
import { JwtVerifier } from '../../platform/auth/jwt-verifier';
import { ID_TOKEN_HEADER, STEP_UP_MAX_AGE_SECONDS } from '../../platform/auth/step-up';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { MySecurityController } from './my-security.controller';
import { MySecurityService } from './my-security.service';
import { SignInMethodChanges } from './sign-in-method-changes';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let zitadel: FakeZitadel;
let service: MySecurityService;

type Tenant = { tenantId: string; organizationId: string; idpOrgId: string };
let t: Tenant;
let zitadelOrgId: string;
let userId: string;
let sub: string;
let loginName: string;

function staff(orgKind: Principal['orgKind'] = 'staff', role: RoleKey = 'sales'): Principal {
  return {
    userId,
    zitadelUserId: sub,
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

function as<T>(fn: () => Promise<T>, p: Principal = staff()): Promise<T> {
  return runWithRequestStore('it-my-security', () => {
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

/** The refusal as `<status> <code>`, or 'resolved'. */
const outcome = (call: Promise<unknown>) =>
  call.then(
    () => 'resolved',
    (e: unknown) =>
      e instanceof HttpException
        ? `${e.getStatus()} ${(e.getResponse() as { code?: string }).code ?? ''}`.trim()
        : String(e),
  );

async function audits(action: string) {
  const { rows } = await ownerPool.query<{ actor_id: string; meta: unknown; after: unknown }>(
    `SELECT actor_id, meta, after FROM audit.audit_events
      WHERE entity_type = 'users' AND entity_id = $1 AND action = $2 ORDER BY seq`,
    [userId, action],
  );
  return rows;
}

const keyPageQuery = () =>
  new URLSearchParams({ loginName, organization: zitadelOrgId }).toString();

const key = (id: string) => ({ id, name: ` Linux, Chrome ${id}` });

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });
  t = await createTenantWithEntity(appPool, { code: 'MS' });
  const { rows } = await ownerPool.query<{ zitadel_org_id: string }>(
    'SELECT zitadel_org_id FROM app.idp_orgs WHERE id = $1',
    [t.idpOrgId],
  );
  zitadelOrgId = rows[0]?.zitadel_org_id ?? '';
}, 180_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  ({ userId } = await createStaffUser(appPool, { ...t }));
  const { rows } = await ownerPool.query<{ zitadel_user_id: string }>(
    'SELECT zitadel_user_id FROM app.users WHERE id = $1',
    [userId],
  );
  sub = rows[0]?.zitadel_user_id ?? '';
  loginName = `person-${userId.slice(0, 8)}@techrida.test`;
  zitadel = new FakeZitadel();
  zitadel.loginNames.set(sub, loginName);
  zitadel.methods.set(sub, {
    ...emptySignInMethods(),
    password: 'current-pw',
    app: 'ready',
  });
  service = new MySecurityService(
    db,
    zitadel.asClient(),
    new AuditService(db),
    new SqlUsersStore(db),
    { OIDC_ISSUER: 'https://auth.bos.test' } as AppConfig,
  );
});

describe('GET /v1/me/security', () => {
  it("lists the caller's methods, the org policy, and what the DELETE routes would allow", async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    zitadel.methods.get(sub)!.passkeys = [key('p-1')];

    await expect(as(() => service.get())).resolves.toEqual({
      hasPassword: true,
      authenticatorApp: true,
      authenticatorAppRemovable: true,
      passkeys: [{ ...key('p-1'), removable: true }],
      securityKeys: [{ ...key('k-1'), removable: true }],
      policy: {
        forceMfa: true,
        authenticatorAppAllowed: true,
        securityKeysAllowed: true,
        passkeysAllowed: true,
      },
    });
  });

  it('marks as not removable what the DELETE routes would refuse', async () => {
    zitadel.methods.get(sub)!.password = null;
    zitadel.methods.get(sub)!.passkeys = [key('p-1')];
    await expect(as(() => service.get())).resolves.toMatchObject({
      authenticatorAppRemovable: false,
      passkeys: [{ ...key('p-1'), removable: false }],
    });
    expect(await outcome(as(() => service.removeAuthenticatorApp()))).toBe(
      '409 last_second_factor',
    );
    expect(await outcome(as(() => service.removePasskey('p-1')))).toBe('409 last_sign_in_method');

    zitadel.methods.get(sub)!.app = null;
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    await expect(as(() => service.get())).resolves.toMatchObject({
      authenticatorAppRemovable: false,
      securityKeys: [{ ...key('k-1'), removable: false }],
    });
    expect(await outcome(as(() => service.removeSecurityKey('k-1')))).toBe(
      '409 last_second_factor',
    );
  });

  it('does not list a key it just removed while ZITADEL still does', async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.startLag();
    await as(() => service.removePasskey('p-1'));
    await expect(as(() => service.get())).resolves.toMatchObject({ passkeys: [key('p-2')] });
  });
});

describe('POST /v1/me/security/add-key/:kind', () => {
  it('answers the page on the sign-in host that adds a passkey or a security key, for this person and org', async () => {
    await expect(as(() => service.addKeyLink('passkey'))).resolves.toEqual({
      url: `https://auth.bos.test/ui/v2/login/passkey/set?${keyPageQuery()}`,
    });
    await expect(as(() => service.addKeyLink('security_key'))).resolves.toEqual({
      url: `https://auth.bos.test/ui/v2/login/u2f/set?${keyPageQuery()}`,
    });
  });

  it('is 403 method_not_allowed for a kind the policy does not allow, and 400 for an unknown kind', async () => {
    zitadel.policy = { ...zitadel.policy, passkeysAllowed: false, securityKeysAllowed: false };
    expect(await outcome(as(() => service.addKeyLink('passkey')))).toBe('403 method_not_allowed');
    expect(await outcome(as(() => service.addKeyLink('security_key')))).toBe(
      '403 method_not_allowed',
    );
    expect(await outcome(as(() => service.addKeyLink('u2f')))).toBe('400 bad_request');
  });

  it('is 503 rather than a link when the sign-in host is not https', async () => {
    service = new MySecurityService(
      db,
      zitadel.asClient(),
      new AuditService(db),
      new SqlUsersStore(db),
      { OIDC_ISSUER: 'http://auth.bos.test' } as AppConfig,
    );
    expect(await outcome(as(() => service.addKeyLink('passkey')))).toBe('503 unavailable');
  });
});

describe('POST /v1/me/security/password', () => {
  it("changes the caller's own password and audits it without the password", async () => {
    await as(() =>
      service.changePassword({ currentPassword: 'current-pw', newPassword: 'next-pw-123!' }),
    );
    expect(zitadel.methods.get(sub)?.password).toBe('next-pw-123!');
    expect(zitadel.securityCalls).toEqual([`SetPassword:${sub}`]);
    const rows = await audits('users.password_changed');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actor_id).toBe(userId);
    expect(JSON.stringify(rows)).not.toMatch(/current-pw|next-pw/);
  });

  it('is 400 current_password_wrong for a wrong current password', async () => {
    expect(
      await outcome(
        as(() => service.changePassword({ currentPassword: 'nope', newPassword: 'next-pw-123!' })),
      ),
    ).toBe('400 current_password_wrong');
    expect(await audits('users.password_changed')).toEqual([]);
  });

  it.each([
    ['DOMAIN-HuJf6 Password is too short', '400 password_policy'],
    ['DOMAIN-ZDLwA Password must contain symbol', '400 password_policy'],
    ['failed_precondition User is locked (COMMAND-JLK35)', '403 forbidden'],
    ['failed_precondition Errors.User.Password.NotChanged (COMMAND-Aesh5)', '400 password_policy'],
    ['failed_precondition Errors.User.Password.NotSet (COMMAND-3nJ4t)', '409 no_password'],
    ['internal something else', '503 unavailable'],
  ])('maps ZITADEL %j to %s', async (detail, expected) => {
    zitadel.failNextWrite = new ZitadelHttpError(ZITADEL_ENDPOINTS.setPassword, 400, detail);
    expect(
      await outcome(
        as(() =>
          service.changePassword({ currentPassword: 'current-pw', newPassword: 'next-pw-123!' }),
        ),
      ),
    ).toBe(expected);
  });

  it('is 400 for a bad body, before ZITADEL', async () => {
    expect(await outcome(as(() => service.changePassword({ currentPassword: 'x' })))).toBe(
      '400 bad_request',
    );
    expect(zitadel.securityCalls).toEqual([]);
  });
});

describe('POST /v1/me/security/password-link', () => {
  it('mails the caller their own set-password link and audits it', async () => {
    await as(() => service.sendPasswordLink());
    expect(zitadel.securityCalls).toEqual([`PasswordReset:${sub}`]);
    expect(await audits('users.password_link_sent')).toHaveLength(1);
  });
});

describe('authenticator app', () => {
  it('starts one for a person without, and a verified code makes it count', async () => {
    zitadel.methods.get(sub)!.app = null;
    await expect(as(() => service.startAuthenticatorApp({}))).resolves.toEqual({
      uri: `otpauth://totp/BOS:${sub}?secret=FAKESECRET`,
      secret: 'FAKESECRET',
    });
    expect(await outcome(as(() => service.verifyAuthenticatorApp({ code: '000000' })))).toBe(
      '400 bad_request',
    );
    await as(() => service.verifyAuthenticatorApp({ code: '123456' }));
    expect(zitadel.methods.get(sub)?.app).toBe('ready');
    const rows = await audits('users.mfa_added');
    expect(rows.map((r) => r.meta)).toEqual([{ method: 'authenticator_app' }]);
    expect(JSON.stringify(rows)).not.toContain('FAKESECRET');
  });

  it('is 409 to start a second one without replace, and replace removes the old one first', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    expect(await outcome(as(() => service.startAuthenticatorApp({})))).toBe('409 conflict');
    await as(() => service.startAuthenticatorApp({ replace: true }));
    expect(zitadel.securityCalls).toEqual([`RemoveTOTP:${sub}`, `RegisterTOTP:${sub}`]);
    expect((await audits('users.mfa_removed')).map((r) => r.meta)).toEqual([
      { method: 'authenticator_app', replaced: true },
    ]);
  });

  it('replace is 409 last_second_factor while the org requires a second step and the app is the only one; nothing is removed', async () => {
    expect(await outcome(as(() => service.startAuthenticatorApp({ replace: true })))).toBe(
      '409 last_second_factor',
    );
    expect(zitadel.securityCalls).toEqual([]);
    expect(zitadel.methods.get(sub)?.app).toBe('ready');
    expect(await audits('users.mfa_removed')).toHaveLength(0);
  });

  it('replace still works when the org does not require a second step', async () => {
    zitadel.policy = { ...zitadel.policy, forceMfa: false };
    await as(() => service.startAuthenticatorApp({ replace: true }));
    expect(zitadel.securityCalls).toEqual([`RemoveTOTP:${sub}`, `RegisterTOTP:${sub}`]);
  });

  it('is 403 method_not_allowed when the policy does not allow an authenticator app', async () => {
    zitadel.methods.get(sub)!.app = null;
    zitadel.policy = { ...zitadel.policy, authenticatorAppAllowed: false };
    expect(await outcome(as(() => service.startAuthenticatorApp({})))).toBe(
      '403 method_not_allowed',
    );
    expect(zitadel.securityCalls).toEqual([]);
  });

  it('removal is 409 last_second_factor while the org requires a second step and it is the only one', async () => {
    expect(await outcome(as(() => service.removeAuthenticatorApp()))).toBe(
      '409 last_second_factor',
    );
    expect(zitadel.methods.get(sub)?.app).toBe('ready');
  });

  it('removes it when a security key remains, or when the org does not require a second step', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    await as(() => service.removeAuthenticatorApp());
    expect(zitadel.methods.get(sub)?.app).toBeNull();
    expect((await audits('users.mfa_removed')).map((r) => r.meta)).toEqual([
      { method: 'authenticator_app' },
    ]);
  });

  it('is 404 when there is no app to remove', async () => {
    zitadel.methods.get(sub)!.app = null;
    zitadel.policy = { ...zitadel.policy, forceMfa: false };
    expect(await outcome(as(() => service.removeAuthenticatorApp()))).toBe('404 not_found');
  });
});

describe('security keys', () => {
  it('removes a key while the app remains, audited with its name', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    await as(() => service.removeSecurityKey('k-1'));
    expect(zitadel.methods.get(sub)?.securityKeys).toEqual([]);
    expect((await audits('users.mfa_removed')).map((r) => r.meta)).toEqual([
      { method: 'security_key', name: key('k-1').name },
    ]);
  });

  it('refuses the last second step with 409 last_second_factor', async () => {
    zitadel.methods.get(sub)!.app = null;
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    expect(await outcome(as(() => service.removeSecurityKey('k-1')))).toBe(
      '409 last_second_factor',
    );
  });

  it('is 404 for a key the caller does not have', async () => {
    expect(await outcome(as(() => service.removeSecurityKey('someone-elses')))).toBe(
      '404 not_found',
    );
    expect(zitadel.securityCalls).toEqual([]);
  });

  it('right after replacing the app, the new app does not count until verified, even while ZITADEL lags', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    zitadel.startLag();
    await as(() => service.startAuthenticatorApp({ replace: true }));
    expect(await outcome(as(() => service.removeSecurityKey('k-1')))).toBe(
      '409 last_second_factor',
    );
  });
});

describe('passkeys', () => {
  it('removes the last two in a row while ZITADEL lags: the second is 409 last_sign_in_method without a password', async () => {
    zitadel.methods.get(sub)!.password = null;
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.startLag();
    await as(() => service.removePasskey('p-1'));
    expect(await outcome(as(() => service.removePasskey('p-2')))).toBe('409 last_sign_in_method');
    expect(zitadel.methods.get(sub)?.passkeys).toEqual([key('p-2')]);
    expect((await audits('users.mfa_removed')).map((r) => r.meta)).toEqual([
      { method: 'passkey', name: key('p-1').name },
    ]);
  });

  it('removes the last passkey of a person who has a password', async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1')];
    await as(() => service.removePasskey('p-1'));
    expect(zitadel.methods.get(sub)?.passkeys).toEqual([]);
  });

  it('a remove ZITADEL refuses outright is forgotten: the key is listed again', async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.failNextWrite = new ZitadelHttpError(ZITADEL_ENDPOINTS.removePasskey, 403, 'denied');
    expect(await outcome(as(() => service.removePasskey('p-1')))).toBe('503 unavailable');
    await expect(as(() => service.get())).resolves.toMatchObject({
      passkeys: [key('p-1'), key('p-2')],
    });
  });

  it('a remove whose outcome is unknown (a timeout) still counts as removed for the guards', async () => {
    zitadel.methods.get(sub)!.password = null;
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.failNextWrite = new Error('ZITADEL /x timed out after 10 s');
    expect(await outcome(as(() => service.removePasskey('p-1')))).toBe('503 unavailable');
    expect(await outcome(as(() => service.removePasskey('p-2')))).toBe('409 last_sign_in_method');
  });
});

describe('a verify whose lease ran out before ZITADEL answered (R6)', () => {
  const expireLease = () =>
    ownerPool.query(
      `UPDATE ops.sync_cursors SET cursor = jsonb_set(cursor::jsonb, '{heldUntil}', '0')::text
        WHERE name = $1`,
      [`users.sign-in-methods:${sub}`],
    );
  const slowVerify = async () => {
    zitadel.methods.get(sub)!.app = 'pending';
    zitadel.startLag();
    let answer!: () => void;
    zitadel.holdVerifyAnswer = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const verify = as(() => service.verifyAuthenticatorApp({ code: '123456' }));
    await vi.waitFor(() => expect(zitadel.methods.get(sub)?.app).toBe('ready'));
    await expireLease();
    return { verify, answer };
  };

  it('still succeeds and counts the app: ZITADEL took the code', async () => {
    const { verify, answer } = await slowVerify();
    answer();
    await verify;
    await expect(as(() => service.get())).resolves.toMatchObject({ authenticatorApp: true });
    expect(await audits('users.mfa_added')).toHaveLength(1);
  });

  it('succeeds without recording when a newer app change came in meanwhile', async () => {
    const { verify, answer } = await slowVerify();
    const other = new SignInMethodChanges(db);
    expect(await other.claim(sub, 'another-request')).toBe(true);
    await other.record(sub, 'another-request', { kind: 'app_removed' });
    answer();
    await verify;
    await expect(as(() => service.get())).resolves.toMatchObject({ authenticatorApp: false });
  });

  it('writes nothing when a removal came in meanwhile, even one already older than the app window', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    const { verify, answer } = await slowVerify();
    const other = new SignInMethodChanges(db);
    expect(await other.claim(sub, 'another-request')).toBe(true);
    await other.record(sub, 'another-request', { kind: 'app_removed' });
    await other.release(sub, 'another-request');
    zitadel.methods.get(sub)!.app = null;
    zitadel.catchUp();
    // The removal ages out of the overlay before the stalled verifier writes.
    await ownerPool.query(
      `UPDATE ops.sync_cursors SET cursor = jsonb_set(cursor::jsonb, '{changes}',
          (SELECT jsonb_agg(jsonb_set(c, '{at}', to_jsonb((c->>'at')::float8 - 61000)))
             FROM jsonb_array_elements(cursor::jsonb->'changes') c))::text
        WHERE name = $1`,
      [`users.sign-in-methods:${sub}`],
    );
    answer();
    await verify;
    await expect(as(() => service.get())).resolves.toMatchObject({ authenticatorApp: false });
    expect(await outcome(as(() => service.removeSecurityKey('k-1')))).toBe(
      '409 last_second_factor',
    );
  });
});

describe('a removal whose outcome is unknown (R1)', () => {
  const timeout = () => new Error('ZITADEL /x timed out after 10 s');

  it('GET still lists the key, and a retry calls ZITADEL again and ends removed', async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.failNextWrite = timeout();
    expect(await outcome(as(() => service.removePasskey('p-1')))).toBe('503 unavailable');
    await expect(as(() => service.get())).resolves.toMatchObject({
      passkeys: [
        { ...key('p-1'), removable: true },
        { ...key('p-2'), removable: true },
      ],
    });
    await as(() => service.removePasskey('p-1'));
    expect(zitadel.securityCalls).toEqual([`RemovePasskey:${sub}:p-1`]);
    expect(zitadel.methods.get(sub)?.passkeys).toEqual([key('p-2')]);
    await expect(as(() => service.get())).resolves.toMatchObject({
      passkeys: [key('p-2')].map((k) => ({ ...k, removable: true })),
    });
  });

  it('the same for the authenticator app', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    zitadel.failNextWrite = timeout();
    expect(await outcome(as(() => service.removeAuthenticatorApp()))).toBe('503 unavailable');
    await expect(as(() => service.get())).resolves.toMatchObject({ authenticatorApp: true });
    await as(() => service.removeAuthenticatorApp());
    expect(zitadel.securityCalls).toEqual([`RemoveTOTP:${sub}`]);
    await expect(as(() => service.get())).resolves.toMatchObject({ authenticatorApp: false });
  });

  it('a 404 from ZITADEL means already gone: success, and the key stays hidden while ZITADEL lags', async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.startLag();
    zitadel.methods.get(sub)!.passkeys = [key('p-2')];
    await as(() => service.removePasskey('p-1'));
    await expect(as(() => service.get())).resolves.toMatchObject({
      passkeys: [{ ...key('p-2'), removable: true }],
    });
    expect((await audits('users.mfa_removed')).map((r) => r.meta)).toEqual([
      { method: 'passkey', name: key('p-1').name },
    ]);
  });

  it("a 404 that is not ZITADEL's own not_found (a proxy page) is a failure: the key stays and still counts", async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.failNextWrite = new ZitadelHttpError(
      ZITADEL_ENDPOINTS.removePasskey,
      404,
      '<html>Not Found</html>',
    );
    expect(await outcome(as(() => service.removePasskey('p-1')))).not.toBe('resolved');
    expect(await audits('users.mfa_removed')).toHaveLength(0);
    await expect(as(() => service.get())).resolves.toMatchObject({
      passkeys: [
        { ...key('p-1'), removable: true },
        { ...key('p-2'), removable: true },
      ],
    });
  });

  it('a refused connection reached nothing, so it records nothing', async () => {
    zitadel.methods.get(sub)!.password = null;
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.failNextWrite = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNREFUSED' },
    });
    expect(await outcome(as(() => service.removePasskey('p-1')))).toBe('503 unavailable');
    await as(() => service.removePasskey('p-2'));
    expect(zitadel.methods.get(sub)?.passkeys).toEqual([key('p-1')]);
  });
});

describe('two removes at once', () => {
  it('cannot both pass the second-step guard: one is removed, the other refused', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    zitadel.startLag();
    const results = await Promise.all([
      outcome(as(() => service.removeAuthenticatorApp())),
      outcome(as(() => service.removeSecurityKey('k-1'))),
    ]);
    expect(results.filter((r) => r === 'resolved')).toHaveLength(1);
    expect(
      results.filter((r) => r === '409 last_second_factor' || r === '409 change_in_progress'),
    ).toHaveLength(1);
    const left = zitadel.methods.get(sub);
    expect((left?.app === 'ready' ? 1 : 0) + (left?.securityKeys.length ?? 0)).toBe(1);
  });
});

describe('a change already running', () => {
  it('is 409 change_in_progress once the wait for the other change runs out', async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    expect(await new SignInMethodChanges(db).claim(sub, 'another-request')).toBe(true);
    expect(await outcome(as(() => service.removePasskey('p-1')))).toBe('409 change_in_progress');
    expect(zitadel.securityCalls).toEqual([]);
  });
});

describe('what the login policy accepts', () => {
  it('a password counts as the way back in only while the policy allows password sign-in', async () => {
    zitadel.methods.get(sub)!.passkeys = [key('p-1')];
    zitadel.policy = { ...zitadel.policy, passwordAllowed: false };
    await expect(as(() => service.get())).resolves.toMatchObject({
      passkeys: [{ ...key('p-1'), removable: false }],
    });
    expect(await outcome(as(() => service.removePasskey('p-1')))).toBe('409 last_sign_in_method');
  });

  it('an authenticator app the policy does not accept is not a second step that remains', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    zitadel.policy = { ...zitadel.policy, authenticatorAppAllowed: false };
    expect(await outcome(as(() => service.removeSecurityKey('k-1')))).toBe(
      '409 last_second_factor',
    );
  });

  it('a security key the policy does not accept is not a second step that remains', async () => {
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    zitadel.policy = { ...zitadel.policy, securityKeysAllowed: false };
    await expect(as(() => service.get())).resolves.toMatchObject({
      authenticatorAppRemovable: false,
    });
    expect(await outcome(as(() => service.removeAuthenticatorApp()))).toBe(
      '409 last_second_factor',
    );
  });

  it('email and SMS codes count whatever the policy says, as Login V2 does', async () => {
    zitadel.methods.get(sub)!.otherOneTimeCodes = 1;
    zitadel.policy = {
      ...zitadel.policy,
      authenticatorAppAllowed: false,
      securityKeysAllowed: false,
    };
    await as(() => service.removeAuthenticatorApp());
    expect(zitadel.methods.get(sub)?.app).toBeNull();
  });

  it('GET reports the policy fields of the contract only', async () => {
    const got = await as(() => service.get());
    expect(Object.keys(got.policy).sort()).toEqual([
      'authenticatorAppAllowed',
      'forceMfa',
      'passkeysAllowed',
      'securityKeysAllowed',
    ]);
  });
});

describe('changes that overlap', () => {
  it('a verify whose answer is delayed across a removal does not bring the app back', async () => {
    zitadel.methods.get(sub)!.app = 'pending';
    zitadel.policy = { ...zitadel.policy, forceMfa: false };
    let answer!: () => void;
    zitadel.holdVerifyAnswer = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const verify = as(() => service.verifyAuthenticatorApp({ code: '123456' }));
    await vi.waitFor(() => expect(zitadel.methods.get(sub)?.app).toBe('ready'));
    const removal = outcome(as(() => service.removeAuthenticatorApp()));
    setTimeout(answer, 300);
    await verify;
    expect(await removal).toBe('resolved');
    expect(zitadel.methods.get(sub)?.app).toBeNull();
    await expect(as(() => service.get())).resolves.toMatchObject({ authenticatorApp: false });
  });

  it('a removed key stays hidden while ZITADEL lags longer than a minute; the app entry keeps its minute', async () => {
    zitadel.policy = { ...zitadel.policy, forceMfa: false };
    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    zitadel.methods.get(sub)!.securityKeys = [key('k-1')];
    zitadel.startLag();
    await as(() => service.removePasskey('p-1'));
    await as(() => service.removeSecurityKey('k-1'));
    await as(() => service.removeAuthenticatorApp());
    await ownerPool.query(
      `UPDATE ops.sync_cursors
          SET cursor = jsonb_set(cursor::jsonb, '{changes}', (
                SELECT jsonb_agg(jsonb_set(c, '{at}', to_jsonb((c->>'at')::float8 - 120000)))
                  FROM jsonb_array_elements(cursor::jsonb->'changes') c))::text
        WHERE name = $1`,
      [`users.sign-in-methods:${sub}`],
    );
    await expect(as(() => service.get())).resolves.toMatchObject({
      passkeys: [{ ...key('p-2') }],
      securityKeys: [],
      authenticatorApp: true,
    });
  });
});

describe('an audit write that fails after ZITADEL changed something', () => {
  it('answers success and logs "audit missing" with the action and the person, never a password', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const failingAudit = { record: () => Promise.reject(new Error('audit down')) };
    service = new MySecurityService(
      db,
      zitadel.asClient(),
      failingAudit as unknown as AuditService,
      new SqlUsersStore(db),
      { OIDC_ISSUER: 'https://auth.bos.test' } as AppConfig,
    );
    zitadel.methods.get(sub)!.passkeys = [key('p-1')];
    await as(() => service.removePasskey('p-1'));
    await as(() =>
      service.changePassword({ currentPassword: 'current-pw', newPassword: 'next-pw-123!' }),
    );
    expect(zitadel.methods.get(sub)?.passkeys).toEqual([]);
    expect(zitadel.methods.get(sub)?.password).toBe('next-pw-123!');
    const lines = JSON.stringify(logged.mock.calls);
    logged.mockRestore();
    expect(lines).toContain('audit missing');
    expect(lines).toContain('users.mfa_removed');
    expect(lines).toContain('users.password_changed');
    expect(lines).toContain(userId);
    expect(lines).not.toMatch(/current-pw|next-pw/);
  });
});

describe('starting an app right after removing one', () => {
  it('is not a false 409 while ZITADEL still lists the removed app', async () => {
    zitadel.policy = { ...zitadel.policy, forceMfa: false };
    zitadel.startLag();
    await as(() => service.removeAuthenticatorApp());
    await expect(as(() => service.startAuthenticatorApp({}))).resolves.toMatchObject({
      secret: 'FAKESECRET',
    });
  });
});

describe('the error codes over HTTP, through the real error filter', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // The current test's service: beforeEach builds a new one per test.
    const current = new Proxy(
      {},
      {
        get: (_t, name) => {
          const method = (service as unknown as Record<string | symbol, unknown>)[name];
          return typeof method === 'function'
            ? (...args: unknown[]) => (method as (...a: unknown[]) => unknown).apply(service, args)
            : undefined;
        },
      },
    );
    const moduleRef = await Test.createTestingModule({
      controllers: [MySecurityController],
      providers: [
        { provide: MySecurityService, useValue: current },
        {
          provide: JwtVerifier,
          useValue: {
            verifyIdToken: () => Promise.resolve({ auth_time: Math.floor(Date.now() / 1000) }),
          },
        },
        { provide: STEP_UP_MAX_AGE_SECONDS, useValue: 300 },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.use((req: { auth?: unknown }, _res: unknown, next: () => void) => {
      const p = staff();
      req.auth = { userId: p.zitadelUserId };
      runWithRequestStore('it-my-security-http', () => {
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
  });

  afterAll(async () => {
    await app?.close();
  });

  const http = () => request(app.getHttpServer() as Server);
  const codeOf = (res: { status: number; body: { error?: { code?: string } } }) =>
    `${res.status} ${res.body.error?.code ?? ''}`;

  it('keeps every profile and security code the routes answer with', async () => {
    zitadel.methods.get(sub)!.app = 'ready';
    zitadel.methods.get(sub)!.password = null;
    zitadel.methods.get(sub)!.passkeys = [key('p-1')];
    expect(
      codeOf(
        await http()
          .delete('/v1/me/security/authenticator-app')
          .set(ID_TOKEN_HEADER, 'aaa.bbb.ccc'),
      ),
    ).toBe('409 last_second_factor');
    expect(
      codeOf(
        await http().delete('/v1/me/security/passkeys/p-1').set(ID_TOKEN_HEADER, 'aaa.bbb.ccc'),
      ),
    ).toBe('409 last_sign_in_method');

    zitadel.methods.get(sub)!.password = 'current-pw';
    expect(
      codeOf(
        await http()
          .post('/v1/me/security/password')
          .send({ currentPassword: 'nope', newPassword: 'next-pw-123!' }),
      ),
    ).toBe('400 current_password_wrong');
    zitadel.failNextWrite = new ZitadelHttpError(
      ZITADEL_ENDPOINTS.setPassword,
      400,
      'DOMAIN-HuJf6 Password is too short',
    );
    expect(
      codeOf(
        await http()
          .post('/v1/me/security/password')
          .send({ currentPassword: 'current-pw', newPassword: 'x' }),
      ),
    ).toBe('400 password_policy');
    zitadel.failNextWrite = new ZitadelHttpError(
      ZITADEL_ENDPOINTS.setPassword,
      400,
      'failed_precondition Errors.User.Password.NotSet (COMMAND-3nJ4t)',
    );
    expect(
      codeOf(
        await http()
          .post('/v1/me/security/password')
          .send({ currentPassword: 'current-pw', newPassword: 'next-pw-123!' }),
      ),
    ).toBe('409 no_password');

    zitadel.policy = { ...zitadel.policy, passkeysAllowed: false };
    expect(
      codeOf(
        await http().post('/v1/me/security/add-key/passkey').set(ID_TOKEN_HEADER, 'aaa.bbb.ccc'),
      ),
    ).toBe('403 method_not_allowed');

    zitadel.methods.get(sub)!.passkeys = [key('p-1'), key('p-2')];
    expect(await new SignInMethodChanges(db).claim(sub, 'another-request')).toBe(true);
    expect(
      codeOf(
        await http().delete('/v1/me/security/passkeys/p-1').set(ID_TOKEN_HEADER, 'aaa.bbb.ccc'),
      ),
    ).toBe('409 change_in_progress');
  });

  it('answers no-store on the read', async () => {
    const res = await http().get('/v1/me/security');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('a portal caller (PROD-U45)', () => {
  type PortalKind = 'customer' | 'vendor';
  interface PortalPerson {
    userId: string;
    sub: string;
    loginName: string;
    p: Principal;
  }
  const portalOrgs = {} as Record<
    PortalKind,
    { partyId: string; idpOrgId: string; zitadelOrgId: string }
  >;
  let customerA: PortalPerson;
  let customerB: PortalPerson;
  let vendor: PortalPerson;

  beforeAll(async () => {
    for (const kind of ['customer', 'vendor'] as const) {
      const party = await createParty(appPool, { tenantId: t.tenantId, kind });
      const { rows } = await ownerPool.query<{ zitadel_org_id: string }>(
        'SELECT zitadel_org_id FROM app.idp_orgs WHERE id = $1',
        [party.idpOrgId],
      );
      portalOrgs[kind] = { ...party, zitadelOrgId: rows[0]?.zitadel_org_id ?? '' };
    }
  });

  async function portalPerson(kind: PortalKind, role: RoleKey): Promise<PortalPerson> {
    const org = portalOrgs[kind];
    const { userId: id } = await createPortalUser(appPool, {
      tenantId: t.tenantId,
      idpOrgId: org.idpOrgId,
    });
    const { rows } = await ownerPool.query<{ zitadel_user_id: string }>(
      'SELECT zitadel_user_id FROM app.users WHERE id = $1',
      [id],
    );
    const personSub = rows[0]?.zitadel_user_id ?? '';
    const personLogin = `${kind}-${id.slice(0, 8)}@portal.test`;
    zitadel.loginNames.set(personSub, personLogin);
    zitadel.methods.set(personSub, {
      ...emptySignInMethods(),
      password: 'current-pw',
      app: 'ready',
    });
    return {
      userId: id,
      sub: personSub,
      loginName: personLogin,
      p: {
        userId: id,
        zitadelUserId: personSub,
        tenantId: t.tenantId,
        organizationId: t.organizationId,
        orgKind: kind,
        partyId: org.partyId,
        idpOrgId: org.idpOrgId,
        roles: [role],
        departmentId: null,
        status: 'active',
        grants: new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>,
      },
    };
  }

  async function auditsOf(person: PortalPerson, action: string) {
    const { rows } = await ownerPool.query<{ actor_id: string; meta: unknown }>(
      `SELECT actor_id, meta FROM audit.audit_events
        WHERE entity_type = 'users' AND entity_id = $1 AND action = $2 ORDER BY seq`,
      [person.userId, action],
    );
    return rows;
  }

  /** The login policy of the customer portal org: a second step required, and only an authenticator app for it. */
  const appOnly = {
    forceMfa: true,
    passwordAllowed: true,
    authenticatorAppAllowed: true,
    securityKeysAllowed: false,
    passkeysAllowed: false,
  };

  beforeEach(async () => {
    customerA = await portalPerson('customer', 'customer_admin');
    customerB = await portalPerson('customer', 'customer_user');
    vendor = await portalPerson('vendor', 'vendor_user');
  });

  it("reads a customer's and a vendor's own methods, under their own portal org's login policy", async () => {
    zitadel.orgPolicies.set(portalOrgs.customer.zitadelOrgId, appOnly);
    zitadel.methods.get(customerA.sub)!.securityKeys = [key('k-a')];
    await expect(as(() => service.get(), customerA.p)).resolves.toEqual({
      hasPassword: true,
      authenticatorApp: true,
      authenticatorAppRemovable: false,
      passkeys: [],
      securityKeys: [{ ...key('k-a'), removable: true }],
      policy: {
        forceMfa: true,
        authenticatorAppAllowed: true,
        securityKeysAllowed: false,
        passkeysAllowed: false,
      },
    });
    zitadel.methods.get(vendor.sub)!.passkeys = [key('p-v')];
    await expect(as(() => service.get(), vendor.p)).resolves.toMatchObject({
      authenticatorApp: true,
      passkeys: [{ ...key('p-v'), removable: true }],
      policy: { passkeysAllowed: true },
    });
  });

  it('changes their own password and mails their own link, audited as themselves', async () => {
    await as(
      () => service.changePassword({ currentPassword: 'current-pw', newPassword: 'next-pw-123!' }),
      customerA.p,
    );
    await as(() => service.sendPasswordLink(), vendor.p);
    expect(zitadel.securityCalls).toEqual([
      `SetPassword:${customerA.sub}`,
      `PasswordReset:${vendor.sub}`,
    ]);
    expect(zitadel.methods.get(customerA.sub)?.password).toBe('next-pw-123!');
    expect((await auditsOf(customerA, 'users.password_changed')).map((r) => r.actor_id)).toEqual([
      customerA.userId,
    ]);
    expect((await auditsOf(vendor, 'users.password_link_sent')).map((r) => r.actor_id)).toEqual([
      vendor.userId,
    ]);
  });

  it('starts, verifies and removes their own authenticator app', async () => {
    zitadel.methods.get(customerA.sub)!.app = null;
    await expect(as(() => service.startAuthenticatorApp({}), customerA.p)).resolves.toEqual({
      uri: `otpauth://totp/BOS:${customerA.sub}?secret=FAKESECRET`,
      secret: 'FAKESECRET',
    });
    await as(() => service.verifyAuthenticatorApp({ code: '123456' }), customerA.p);
    expect(zitadel.methods.get(customerA.sub)?.app).toBe('ready');
    zitadel.methods.get(customerA.sub)!.securityKeys = [key('k-a')];
    await as(() => service.removeAuthenticatorApp(), customerA.p);
    expect(zitadel.securityCalls).toEqual([
      `RegisterTOTP:${customerA.sub}`,
      `VerifyTOTPRegistration:${customerA.sub}`,
      `RemoveTOTP:${customerA.sub}`,
    ]);
    expect((await auditsOf(customerA, 'users.mfa_added')).map((r) => r.meta)).toEqual([
      { method: 'authenticator_app' },
    ]);
    expect((await auditsOf(customerA, 'users.mfa_removed')).map((r) => r.meta)).toEqual([
      { method: 'authenticator_app' },
    ]);
  });

  it('removes their own security key and passkey', async () => {
    zitadel.methods.get(vendor.sub)!.securityKeys = [key('k-v')];
    zitadel.methods.get(vendor.sub)!.passkeys = [key('p-v')];
    await as(() => service.removeSecurityKey('k-v'), vendor.p);
    await as(() => service.removePasskey('p-v'), vendor.p);
    expect(zitadel.securityCalls).toEqual([
      `RemoveU2F:${vendor.sub}:k-v`,
      `RemovePasskey:${vendor.sub}:p-v`,
    ]);
    expect((await auditsOf(vendor, 'users.mfa_removed')).map((r) => r.meta)).toEqual([
      { method: 'security_key', name: key('k-v').name },
      { method: 'passkey', name: key('p-v').name },
    ]);
  });

  it('builds the add-key link with their own login name and their own portal org', async () => {
    await expect(as(() => service.addKeyLink('passkey'), customerA.p)).resolves.toEqual({
      url: `https://auth.bos.test/ui/v2/login/passkey/set?${new URLSearchParams({
        loginName: customerA.loginName,
        organization: portalOrgs.customer.zitadelOrgId,
      }).toString()}`,
    });
    await expect(as(() => service.addKeyLink('security_key'), vendor.p)).resolves.toEqual({
      url: `https://auth.bos.test/ui/v2/login/u2f/set?${new URLSearchParams({
        loginName: vendor.loginName,
        organization: portalOrgs.vendor.zitadelOrgId,
      }).toString()}`,
    });
  });

  it("never removes the last second step their portal org's policy accepts (forceMfa, authenticator app only)", async () => {
    zitadel.orgPolicies.set(portalOrgs.customer.zitadelOrgId, appOnly);
    expect(await outcome(as(() => service.removeAuthenticatorApp(), customerA.p))).toBe(
      '409 last_second_factor',
    );
    // A security key the policy does not accept is no second step that remains.
    zitadel.methods.get(customerA.sub)!.securityKeys = [key('k-a')];
    expect(await outcome(as(() => service.removeAuthenticatorApp(), customerA.p))).toBe(
      '409 last_second_factor',
    );
    expect(zitadel.methods.get(customerA.sub)?.app).toBe('ready');
    expect(zitadel.securityCalls).toEqual([]);
  });

  it("acts only on themselves: another customer's or a vendor's key id is not one of theirs", async () => {
    zitadel.methods.get(customerB.sub)!.securityKeys = [key('k-b')];
    zitadel.methods.get(customerB.sub)!.passkeys = [key('p-b')];
    expect(await outcome(as(() => service.removeSecurityKey('k-b'), customerA.p))).toBe(
      '404 not_found',
    );
    expect(await outcome(as(() => service.removePasskey('p-b'), customerA.p))).toBe(
      '404 not_found',
    );
    expect(await outcome(as(() => service.removePasskey('p-b'), vendor.p))).toBe('404 not_found');
    expect(zitadel.securityCalls).toEqual([]);
    expect(zitadel.methods.get(customerB.sub)?.securityKeys).toEqual([key('k-b')]);
    expect(zitadel.methods.get(customerB.sub)?.passkeys).toEqual([key('p-b')]);
  });

  describe('over HTTP, through the step-up check and the real error filter', () => {
    let app: INestApplication;

    beforeAll(async () => {
      const current = new Proxy(
        {},
        {
          get: (_t, name) => {
            const method = (service as unknown as Record<string | symbol, unknown>)[name];
            return typeof method === 'function'
              ? (...args: unknown[]) =>
                  (method as (...a: unknown[]) => unknown).apply(service, args)
              : undefined;
          },
        },
      );
      const moduleRef = await Test.createTestingModule({
        controllers: [MySecurityController],
        providers: [
          { provide: MySecurityService, useValue: current },
          {
            provide: JwtVerifier,
            useValue: {
              verifyIdToken: () => Promise.resolve({ auth_time: Math.floor(Date.now() / 1000) }),
            },
          },
          { provide: STEP_UP_MAX_AGE_SECONDS, useValue: 300 },
        ],
      }).compile();
      app = moduleRef.createNestApplication({ logger: false });
      app.use((req: { auth?: unknown }, _res: unknown, next: () => void) => {
        const p = customerA.p;
        req.auth = { userId: p.zitadelUserId };
        runWithRequestStore('it-my-security-portal-http', () => {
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
    });

    afterAll(async () => {
      await app?.close();
    });

    const http = () => request(app.getHttpServer() as Server);
    const codeOf = (res: { status: number; body: { error?: { code?: string } } }) =>
      `${res.status} ${res.body.error?.code ?? ''}`;

    it('asks a customer for a fresh sign-in on the same routes as staff, then applies the guards', async () => {
      zitadel.orgPolicies.set(portalOrgs.customer.zitadelOrgId, appOnly);
      zitadel.methods.get(customerA.sub)!.securityKeys = [key('k-a')];
      expect(codeOf(await http().delete('/v1/me/security/authenticator-app'))).toBe(
        '401 step_up_required',
      );
      expect(codeOf(await http().delete('/v1/me/security/security-keys/k-a'))).toBe(
        '401 step_up_required',
      );
      expect(codeOf(await http().post('/v1/me/security/add-key/passkey'))).toBe(
        '401 step_up_required',
      );
      expect(
        codeOf(await http().post('/v1/me/security/authenticator-app').send({ replace: true })),
      ).toBe('401 step_up_required');
      zitadel.methods.get(customerA.sub)!.passkeys = [key('p-a')];
      expect(codeOf(await http().delete('/v1/me/security/passkeys/p-a'))).toBe(
        '401 step_up_required',
      );
      expect(zitadel.securityCalls).toEqual([]);
      expect(
        codeOf(
          await http()
            .delete('/v1/me/security/authenticator-app')
            .set(ID_TOKEN_HEADER, 'aaa.bbb.ccc'),
        ),
      ).toBe('409 last_second_factor');
      const res = await http().get('/v1/me/security');
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
    });
  });
});
