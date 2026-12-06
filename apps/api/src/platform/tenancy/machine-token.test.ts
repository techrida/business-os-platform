// What a ZITADEL machine token (a service account) can do at the tenancy interceptor (X-S08, AC-1).
// Z1 and Z2 state the behaviour before API clients existed; M1 to M8 the machine path of an API client.
// The fakes are those of tenancy.interceptor.test.ts.
import 'reflect-metadata';

import type { AccessLevel, Permission, RoleKey, Scope } from '@bos/contracts';
import {
  type CallHandler,
  type ExecutionContext,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthIdentity } from '../auth/claims';
import type { ApiClientDirectory, MachineClient } from '../authz/api-client-directory';
import { AnyAuthenticated, Can, PublicApi } from '../authz/decorators';
import { type Principal, principal } from '../authz/principal';
import type { RoleCache } from '../authz/role-cache';
import type { EntityMembership, ResolvedUser, UserDirectory } from '../authz/user-directory';
import type { IdpOrgResolver, ResolvedIdpOrg } from './idp-org-resolver';
import { ctx, runWithRequestStore, type RequestContext } from './request-context';
import { TenancyInterceptor } from './tenancy.interceptor';

const TENANT = '11111111-1111-4111-8111-111111111111';
const ENTITY_A = '22222222-2222-4222-8222-222222222222';
const ENTITY_B = '44444444-4444-4444-8444-444444444444';
const ENTITY_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const STAFF: ResolvedIdpOrg = {
  idpOrgId: '99999999-9999-4999-8999-999999999999',
  tenantId: TENANT,
  kind: 'staff',
  partyId: null,
  entityIds: [ENTITY_A, ENTITY_B, ENTITY_C],
  defaultEntityId: ENTITY_A,
};
const ZIT_ORG = 'zit-staff';
const APP_USER_ID = '33333333-3333-4333-8333-333333333333';
const MACHINE_SUB = 'machine-1';

const MEMBERSHIP_A: EntityMembership = {
  organizationId: ENTITY_A,
  isDefault: true,
  roleKeys: null,
  departmentId: null,
};

/** Role → grants, as the role table would hold them. */
const TABLE: Record<string, ReadonlyMap<Permission, Scope>> = {
  finance: new Map<Permission, Scope>([['admin.users.read', 'all']]),
  sales: new Map<Permission, Scope>([['approvals.requests.read', 'own']]),
};

class Routes {
  @Can('admin.users.read')
  readUsers(): string {
    return 'ok';
  }

  @AnyAuthenticated()
  me(): string {
    return 'ok';
  }
}

class PublicRoutes {
  @PublicApi()
  @Can('admin.users.read')
  probe(): string {
    return 'ok';
  }

  @PublicApi()
  @AnyAuthenticated()
  open(): string {
    return 'ok';
  }
}

type Handler = (...args: never[]) => unknown;
type Req = { auth?: AuthIdentity; headers: Record<string, string | string[] | undefined> };

function httpContext(
  req: Req,
  cls: abstract new (...args: never[]) => unknown,
  handler: Handler,
): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    getHandler: () => handler,
    getClass: () => cls,
  } as unknown as ExecutionContext;
}

const next: CallHandler = { handle: () => of('handled') };

/** A token of the machine user `machine-1` in the staff org, with these roles per org. */
function auth(rolesByOrg: Record<string, readonly RoleKey[]>): AuthIdentity {
  return {
    userId: MACHINE_SUB,
    zitadelOrgId: ZIT_ORG,
    roles: [],
    rolesByOrg,
    tokenExp: 1_900_000_000,
  };
}

let now = 1_000_000;
let resolveCalls: number;
let status: Principal['status'];
let grantRequests: { roles: readonly RoleKey[]; level: AccessLevel }[];
let tokenOrg: ResolvedIdpOrg;
let row: { tenantId: string; idpOrgId: string; memberships: EntityMembership[] };
let epoch = '0:0';
let res: { setHeader: ReturnType<typeof vi.fn> };

const roleCache = {
  current: (_t: string) =>
    Promise.resolve({
      epoch,
      grantsFor: (roles: readonly RoleKey[], level: AccessLevel = 'staff') => {
        grantRequests.push({ roles, level });
        const merged = new Map<Permission, Scope>();
        for (const role of roles) for (const [p, s] of TABLE[role] ?? []) merged.set(p, s);
        return merged;
      },
    }),
} as unknown as RoleCache;

function fakeDirectory(): UserDirectory {
  return {
    resolve: () => {
      resolveCalls += 1;
      const user: ResolvedUser = { userId: APP_USER_ID, status, ...row };
      return Promise.resolve(user);
    },
  } as unknown as UserDirectory;
}

function build(apiClients?: ApiClientDirectory): TenancyInterceptor {
  const orgs = { resolve: () => Promise.resolve(tokenOrg) } as unknown as IdpOrgResolver;
  return apiClients === undefined
    ? new TenancyInterceptor(orgs, new Reflector(), fakeDirectory(), roleCache, () => now)
    : new TenancyInterceptor(
        orgs,
        new Reflector(),
        fakeDirectory(),
        roleCache,
        () => now,
        apiClients,
      );
}

interface Ran {
  result: unknown;
  bound: Principal;
  context: RequestContext;
}

function run(
  interceptor: TenancyInterceptor,
  identity: AuthIdentity,
  cls: abstract new (...args: never[]) => unknown,
  handler: Handler,
  entityHeader?: string,
): Promise<Ran> {
  const headers = entityHeader === undefined ? {} : { 'x-entity-id': entityHeader };
  return runWithRequestStore('corr-1', async () => {
    const observable = await interceptor.intercept(
      httpContext({ auth: identity, headers }, cls, handler),
      next,
    );
    const context = ctx();
    return { result: await lastValueFrom(observable), bound: principal(), context };
  });
}

/** The 403 body the interceptor threw, or a failure if it let the request through. */
async function denial(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ForbiddenException);
  return (err as ForbiddenException).getResponse() as Record<string, unknown>;
}

const NO_ROLE_BODY = {
  code: 'forbidden',
  message: 'No project role has been granted',
  reason: 'no_permission',
};

describe('a ZITADEL machine token at the tenancy interceptor', () => {
  let interceptor: TenancyInterceptor;

  beforeEach(() => {
    now = 1_000_000;
    epoch = '0:0';
    resolveCalls = 0;
    status = 'active';
    grantRequests = [];
    tokenOrg = STAFF;
    row = { tenantId: STAFF.tenantId, idpOrgId: STAFF.idpOrgId, memberships: [MEMBERSHIP_A] };
    res = { setHeader: vi.fn() };
    interceptor = build();
  });

  it('Z1 today: a machine token with no project role is refused on every route', async () => {
    expect(await denial(run(interceptor, auth({}), Routes, Routes.prototype.readUsers))).toEqual(
      NO_ROLE_BODY,
    );
    expect(await denial(run(interceptor, auth({}), Routes, Routes.prototype.me))).toEqual(
      NO_ROLE_BODY,
    );
    expect(resolveCalls).toBe(0);
  });

  it('Z2 today: a machine token with a project role acts like a person', async () => {
    const ran = await run(
      interceptor,
      auth({ [ZIT_ORG]: ['finance'] }),
      Routes,
      Routes.prototype.readUsers,
    );
    expect(ran.result).toBe('handled');
    expect(ran.bound.roles).toEqual(['finance']);
    expect(ran.bound.userId).toBe(APP_USER_ID);
    expect('machine' in ran.bound).toBe(false);
    expect(resolveCalls).toBe(1);
  });
});

const MACHINE_USER_ID = '55555555-5555-4555-8555-555555555555';
const CLIENT_ID = '66666666-6666-4666-8666-666666666666';

function client(over: Partial<MachineClient> = {}): MachineClient {
  return {
    id: CLIENT_ID,
    userId: MACHINE_USER_ID,
    organizationId: ENTITY_A,
    status: 'active',
    permissionKeys: ['admin.users.read'],
    requestsPerMinute: 60,
    requestsPerDay: 10_000,
    expiresAt: null,
    ...over,
  };
}

/** Whether a principal was bound before the request was refused. */
function refused(
  interceptor: TenancyInterceptor,
  identity: AuthIdentity,
  cls: abstract new (...args: never[]) => unknown,
  handler: Handler,
): Promise<{ err: unknown; principalBound: boolean }> {
  return runWithRequestStore('corr-1', async () => {
    const err: unknown = await interceptor
      .intercept(httpContext({ auth: identity, headers: {} }, cls, handler), next)
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    let principalBound = true;
    try {
      principal();
    } catch {
      principalBound = false;
    }
    return { err, principalBound };
  });
}

const forbiddenBody = (reason: string) => ({ code: 'forbidden', message: 'Forbidden', reason });

describe('API clients (X-S08)', () => {
  let apiClients: {
    findByZitadelUserId: ReturnType<typeof vi.fn>;
    hit: ReturnType<typeof vi.fn>;
    recordUse: ReturnType<typeof vi.fn>;
  };
  let interceptor: TenancyInterceptor;

  beforeEach(() => {
    now = 1_000_000;
    epoch = '0:0';
    resolveCalls = 0;
    status = 'active';
    grantRequests = [];
    tokenOrg = STAFF;
    row = { tenantId: STAFF.tenantId, idpOrgId: STAFF.idpOrgId, memberships: [MEMBERSHIP_A] };
    res = { setHeader: vi.fn() };
    apiClients = {
      findByZitadelUserId: vi.fn(),
      hit: vi.fn().mockResolvedValue({ allowed: true }),
      recordUse: vi.fn(),
    };
    interceptor = build(apiClients as unknown as ApiClientDirectory);
  });

  it('M1 a user with no API client keeps the person path', async () => {
    apiClients.findByZitadelUserId.mockResolvedValue(null);
    expect(await denial(run(interceptor, auth({}), Routes, Routes.prototype.readUsers))).toEqual(
      NO_ROLE_BODY,
    );
    expect(resolveCalls).toBe(0);
    const ran = await run(
      interceptor,
      auth({ [ZIT_ORG]: ['finance'] }),
      Routes,
      Routes.prototype.readUsers,
    );
    expect(ran.result).toBe('handled');
    expect(ran.bound.roles).toEqual(['finance']);
    expect('machine' in ran.bound).toBe(false);
    expect(apiClients.findByZitadelUserId).toHaveBeenCalledWith(
      { tenantId: TENANT, organizationId: ENTITY_A },
      MACHINE_SUB,
    );
  });

  it('M2 an API client is refused on a route without @PublicApi', async () => {
    apiClients.findByZitadelUserId.mockResolvedValue(
      client({ permissionKeys: ['admin.users.read'] }),
    );
    expect(await denial(run(interceptor, auth({}), Routes, Routes.prototype.readUsers))).toEqual(
      forbiddenBody('no_permission'),
    );
    const ran = await run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe);
    expect(ran.result).toBe('handled');
  });

  it('M3 an API client may use only the keys on its row and never role grants', async () => {
    apiClients.findByZitadelUserId.mockResolvedValue(
      client({ permissionKeys: ['approvals.requests.read'] }),
    );
    const finance = auth({ [ZIT_ORG]: ['finance'] });
    expect(
      await denial(run(interceptor, finance, PublicRoutes, PublicRoutes.prototype.probe)),
    ).toEqual(forbiddenBody('no_permission'));
    expect(
      await denial(run(interceptor, finance, PublicRoutes, PublicRoutes.prototype.open)),
    ).toEqual(forbiddenBody('no_permission'));
    expect(resolveCalls).toBe(0);
  });

  it('M4 the machine principal is bound with its company and no roles', async () => {
    apiClients.findByZitadelUserId.mockResolvedValue(client({ organizationId: ENTITY_B }));
    const ran = await run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe);
    expect(ran.result).toBe('handled');
    expect(ran.bound.machine?.apiClientId).toBe(CLIENT_ID);
    expect(ran.bound.organizationId).toBe(ENTITY_B);
    expect(ran.bound.roles).toEqual([]);
    expect(ran.bound.userId).toBe(MACHINE_USER_ID);
    expect(ran.context.organizationId).toBe(ENTITY_B);
    expect(apiClients.recordUse).toHaveBeenCalledWith(
      { tenantId: TENANT, organizationId: ENTITY_B },
      CLIENT_ID,
    );

    expect(
      await denial(
        run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe, ENTITY_A),
      ),
    ).toEqual(forbiddenBody('entity_not_permitted'));
  });

  it('M5 a revoked or expired client is refused at once', async () => {
    apiClients.findByZitadelUserId.mockResolvedValue(client({ status: 'revoked' }));
    expect(
      await denial(run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe)),
    ).toEqual(forbiddenBody('inactive_user'));

    interceptor = build(apiClients as unknown as ApiClientDirectory);
    apiClients.findByZitadelUserId.mockResolvedValue(client({ expiresAt: new Date(now - 1) }));
    expect(
      await denial(run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe)),
    ).toEqual(forbiddenBody('inactive_user'));

    interceptor = build(apiClients as unknown as ApiClientDirectory);
    apiClients.findByZitadelUserId.mockResolvedValue(client());
    await run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe);
    epoch = '0:1';
    apiClients.findByZitadelUserId.mockResolvedValue(client({ status: 'revoked' }));
    expect(
      await denial(run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe)),
    ).toEqual(forbiddenBody('inactive_user'));
  });

  it('M6 over the limit is 429 with Retry-After', async () => {
    apiClients.findByZitadelUserId.mockResolvedValue(client());
    apiClients.hit.mockResolvedValue({ allowed: false, retryAfter: 17 });
    const { err, principalBound } = await refused(
      interceptor,
      auth({}),
      PublicRoutes,
      PublicRoutes.prototype.probe,
    );
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(429);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '17');
    expect(principalBound).toBe(false);
    expect(apiClients.hit).toHaveBeenCalledWith(TENANT, client());
  });

  it('M7 the client lookup is cached per epoch', async () => {
    apiClients.findByZitadelUserId.mockResolvedValue(client());
    await run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe);
    await run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe);
    expect(apiClients.findByZitadelUserId).toHaveBeenCalledTimes(1);
    epoch = '0:1';
    await run(interceptor, auth({}), PublicRoutes, PublicRoutes.prototype.probe);
    expect(apiClients.findByZitadelUserId).toHaveBeenCalledTimes(2);
  });

  it("M8 no directory means today's path", async () => {
    const plain = build();
    expect(await denial(run(plain, auth({}), Routes, Routes.prototype.readUsers))).toEqual(
      NO_ROLE_BODY,
    );
    const ran = await run(
      plain,
      auth({ [ZIT_ORG]: ['finance'] }),
      Routes,
      Routes.prototype.readUsers,
    );
    expect(ran.result).toBe('handled');
    expect(ran.bound.roles).toEqual(['finance']);
    expect('machine' in ran.bound).toBe(false);
    expect(apiClients.findByZitadelUserId).not.toHaveBeenCalled();
  });
});
