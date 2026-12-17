// The cross-tenant suite. Real: the whole AppModule, Postgres reached as `bos_app` (the API's production role, so
// tenant policies apply), Valkey and signed tokens from the in-process issuer. Two tenants are built here, each with
// its kernel seed and a Founder. For every route family with a record builder, the builder makes one record in
// tenant A, then tenant B's Founder calls every route of that family with the record's address and must get 403 or
// 404. A route family with no builder fails the suite unless it is on CROSS_TENANT_PENDING (pending.ts).
// Run with: pnpm --filter @bos/api test:e2e src/testing/cross-tenant/cross-tenant.e2e.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as joinPath, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ErrorBodySchema } from '@bos/contracts';
import { createParty, createPortalUser, createStaffUser } from '@bos/db';
import { TEST_OWNER_PASSWORD } from '@bos/db/testing';
import { Module, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { createTwoTenants } from '../../../../../packages/db/src/testing/fixtures';
import { seedKernelRows } from '../../../../../tools/seed-zitadel/src/db-seed';
import { CLIENT_ID, startApp, type TestApp } from '../../../test/e2e/support/app';
import { IS_PUBLIC_KEY } from '../../platform/auth/public.decorator';
import { ANY_AUTHENTICATED_KEY, CAN_KEY } from '../../platform/authz/decorators';
import type { CrossTenantBuilder, CrossTenantContext } from './builder';
import {
  checkCoverage,
  familyOf,
  fillTemplate,
  isAddressable,
  pickControlRoute,
  routeKey,
  uncoveredFamilies,
  type SweepRoute,
} from './match';
import { CROSS_TENANT_PENDING } from './pending';

/** `public`: @Public. `can`: @Can (wins over @AnyAuthenticated, as in the interceptor). `none`: a bug. */
type RouteKind = 'public' | 'can' | 'any' | 'none';

interface RouteInfo {
  method: string;
  /** The template, for messages and for the public-route comparison. */
  template: string;
  kind: RouteKind;
}

const asArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [''];

const join = (a: string, b: string): string =>
  '/' +
  [a, b]
    .flatMap((part) => part.split('/'))
    .filter((part) => part.length > 0)
    .join('/');

const label = (r: RouteInfo): string => `${r.method} ${r.template}`;

let t: TestApp;
let ownerPool: Pool;
let appPool: Pool;
let ctx: CrossTenantContext;
let routes: RouteInfo[];
let builders: { file: string; builder: CrossTenantBuilder }[];
let filesRoot = '';
let previousFilesRoot: string | undefined;
let previousDocsLinkSecret: string | undefined;
let bearerA: string;
let bearerB: string;
let portalBearerA: string;
let portalBearerB: string;
/** The ZITADEL user id behind each bearer, so every request can carry a fresh ID token of the same user (step-up). */
const subOf = new Map<string, string>();

function listRoutes(): RouteInfo[] {
  const discovery = t.app.get(DiscoveryService);
  const scanner = t.app.get(MetadataScanner);
  const reflector = t.app.get(Reflector);
  // Keyed by "METHOD template": a controller declared by two modules is listed twice by Nest.
  const found = new Map<string, RouteInfo>();

  for (const wrapper of discovery.getControllers()) {
    const controller = wrapper.metatype;
    if (typeof controller !== 'function') continue;
    const prototype = controller.prototype as Record<string, unknown>;
    const controllerPaths = asArray(Reflect.getMetadata(PATH_METADATA, controller));

    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue; // not a route handler
      // Method metadata overrides class metadata, read the same way the guard and interceptor do.
      const targets = [handler, controller];
      const meta = (key: string): unknown => reflector.getAllAndOverride<unknown>(key, targets);
      const kind: RouteKind =
        meta(IS_PUBLIC_KEY) === true
          ? 'public'
          : meta(CAN_KEY) !== undefined
            ? 'can'
            : meta(ANY_AUTHENTICATED_KEY) === true
              ? 'any'
              : 'none';

      for (const base of controllerPaths) {
        for (const sub of asArray(Reflect.getMetadata(PATH_METADATA, handler))) {
          const template = join(base, sub);
          const route: RouteInfo = {
            method: RequestMethod[method] ?? String(method),
            template,
            kind,
          };
          found.set(label(route), route);
        }
      }
    }
  }
  return [...found.values()];
}

/** Every `*.cross-tenant.ts` file under apps/api/src, imported, with one entry per builder it exports. */
async function loadBuilders(): Promise<{ file: string; builder: CrossTenantBuilder }[]> {
  const srcRoot = fileURLToPath(new URL('../../', import.meta.url));
  const paths = readdirSync(srcRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.cross-tenant.ts'))
    .map((entry) => joinPath(entry.parentPath, entry.name))
    .sort();
  const found: { file: string; builder: CrossTenantBuilder }[] = [];
  for (const path of paths) {
    const mod = (await import(/* @vite-ignore */ path)) as { crossTenantBuilders?: unknown };
    if (!Array.isArray(mod.crossTenantBuilders)) {
      throw new Error(
        'cross-tenant: ' + relative(srcRoot, path) + ' must export crossTenantBuilders',
      );
    }
    for (const builder of mod.crossTenantBuilders as CrossTenantBuilder[]) {
      found.push({ file: relative(srcRoot, path), builder });
    }
  }
  return found;
}

async function sendAs(
  route: SweepRoute,
  path: string,
  authorization: string,
  body: unknown,
  query?: Readonly<Record<string, string>>,
) {
  const sub = subOf.get(authorization);
  if (sub === undefined) throw new Error('cross-tenant: no user for this bearer');
  // Minted per request: a long run never sends a stale sign-in.
  const idToken = await t.issuer.mintIdToken({
    sub,
    authTime: Math.floor(Date.now() / 1000) - 10,
    audience: CLIENT_ID,
  });
  const http = t.http();
  const req =
    route.method === 'GET'
      ? http.get(path).query(query ?? {})
      : route.method === 'POST'
        ? http.post(path).send(body as object)
        : route.method === 'PUT' &&
            route.template.endsWith('/proof-files/:docId/versions/:verId/content')
          ? http
              .put(path)
              .set('content-type', 'application/pdf')
              .send(Buffer.from('%PDF-1.4\n% cross-tenant proof fixture\n'))
          : route.method === 'PUT' &&
              route.template.endsWith('/signature-image/:docId/versions/:verId/content')
            ? http
                .put(path)
                .set('content-type', 'image/png')
                .send(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
            : route.method === 'PUT'
              ? http.put(path).send(body as object)
              : route.method === 'PATCH'
                ? http.patch(path).send(body as object)
                : route.method === 'DELETE'
                  ? http.delete(path).query(body as object)
                  : undefined;
  if (req === undefined)
    throw new Error(`cross-tenant suite cannot send ${route.method} yet; extend sendAs()`);
  return await req
    .set('idempotency-key', randomUUID())
    .set('authorization', authorization)
    .set('x-bos-id-token', idToken);
}

const sweepRoutes = (): SweepRoute[] =>
  routes
    .filter((r) => r.kind !== 'public')
    .map((r) => ({ method: r.method, template: r.template }));

/** The addressable sweep routes of the builder's families, sorted by template then method. */
const routesOf = (builder: CrossTenantBuilder): SweepRoute[] =>
  sweepRoutes()
    .filter((r) => isAddressable(r.template) && builder.families.includes(familyOf(r.template)))
    .sort(
      (x, y) =>
        (x.template < y.template ? -1 : x.template > y.template ? 1 : 0) ||
        (x.method < y.method ? -1 : x.method > y.method ? 1 : 0),
    );

const bodyOf = (
  builder: CrossTenantBuilder,
  route: SweepRoute,
  params: Readonly<Record<string, string>>,
): unknown => {
  const key = routeKey(route);
  return builder.body?.(key, params) ?? builder.bodies?.[key] ?? {};
};

beforeAll(async () => {
  const e2e = inject('e2e');
  const owner = new URL(e2e.databaseUrl);
  owner.username = 'bos_owner';
  owner.password = TEST_OWNER_PASSWORD;
  ownerPool = new Pool({ connectionString: owner.toString(), max: 2 });
  appPool = new Pool({ connectionString: e2e.databaseUrl, max: 2 });

  const { a, b } = await createTwoTenants(ownerPool);
  // seedKernelRows runs its own BEGIN/COMMIT, so it needs one dedicated connection, not the pool. Without the role
  // tables every request is refused.
  for (const tenant of [a, b]) {
    const client = await appPool.connect();
    try {
      await seedKernelRows(client, {
        tenantId: tenant.tenantId,
        organizationId: tenant.organizationId,
        correlationId: 'cross-tenant-seed',
      });
    } finally {
      client.release();
    }
  }
  const userA = (await createStaffUser(ownerPool, { ...a, roleKeys: ['founder'] })).userId;
  const userB = (await createStaffUser(ownerPool, { ...b, roleKeys: ['founder'] })).userId;
  const partyA = await createParty(ownerPool, {
    tenantId: a.tenantId,
    kind: 'customer',
    organizationId: a.organizationId,
  });
  const partyB = await createParty(ownerPool, {
    tenantId: b.tenantId,
    kind: 'customer',
    organizationId: b.organizationId,
  });
  const portalUserA = await createPortalUser(ownerPool, {
    tenantId: a.tenantId,
    idpOrgId: partyA.idpOrgId,
  });
  const portalUserB = await createPortalUser(ownerPool, {
    tenantId: b.tenantId,
    idpOrgId: partyB.idpOrgId,
  });

  // The fixtures mint random ZITADEL ids; a token must carry the stored ones.
  const { rows: userRows } = await ownerPool.query<{ id: string; zitadel_user_id: string }>(
    'SELECT id, zitadel_user_id FROM app.users WHERE id = ANY($1::uuid[])',
    [[userA, userB, portalUserA.userId, portalUserB.userId]],
  );
  const { rows: orgRows } = await ownerPool.query<{ id: string; zitadel_org_id: string }>(
    'SELECT id, zitadel_org_id FROM app.idp_orgs WHERE id = ANY($1::uuid[])',
    [[a.idpOrgId, b.idpOrgId, partyA.idpOrgId, partyB.idpOrgId]],
  );
  const zitadelUserOf = (id: string): string => {
    const found = userRows.find((r) => r.id === id)?.zitadel_user_id;
    if (found === undefined) throw new Error(`users row ${id} was not seeded`);
    return found;
  };
  const zitadelOrgOf = (id: string): string => {
    const found = orgRows.find((r) => r.id === id)?.zitadel_org_id;
    if (found === undefined) throw new Error(`idp_orgs row ${id} was not seeded`);
    return found;
  };

  // The files root of this e2e run is a fresh temp directory, set before startApp so Config reads it.
  previousFilesRoot = process.env.FILES_ROOT;
  previousDocsLinkSecret = process.env.DOCS_LINK_SECRET;
  filesRoot = await mkdtemp(joinPath(tmpdir(), 'bos-e2e-cross-tenant-'));
  process.env.FILES_ROOT = filesRoot;
  process.env.DOCS_LINK_SECRET = randomUUID().repeat(3);

  ctx = {
    ownerPool,
    tenantA: a,
    tenantB: b,
    userA,
    userB,
    portalA: { ...portalUserA, ...partyA },
    portalB: { ...portalUserB, ...partyB },
    filesRoot,
  };

  // DiscoveryService lives in DiscoveryModule, which AppModule does not import: wrap it.
  t = await startApp({
    wrapRoot: (appModule) => {
      class CrossTenantRoot {}
      Module({ imports: [appModule, DiscoveryModule] })(CrossTenantRoot);
      return CrossTenantRoot;
    },
  });

  bearerA =
    'Bearer ' +
    (await t.token(
      { zitadelOrgId: zitadelOrgOf(a.idpOrgId) },
      { userId: zitadelUserOf(userA), roles: ['founder'] },
    ));
  bearerB =
    'Bearer ' +
    (await t.token(
      { zitadelOrgId: zitadelOrgOf(b.idpOrgId) },
      { userId: zitadelUserOf(userB), roles: ['founder'] },
    ));

  portalBearerA =
    'Bearer ' +
    (await t.token(
      { zitadelOrgId: zitadelOrgOf(partyA.idpOrgId) },
      { userId: zitadelUserOf(portalUserA.userId), roles: ['customer_admin'] },
    ));
  portalBearerB =
    'Bearer ' +
    (await t.token(
      { zitadelOrgId: zitadelOrgOf(partyB.idpOrgId) },
      { userId: zitadelUserOf(portalUserB.userId), roles: ['customer_admin'] },
    ));

  subOf.set(bearerA, zitadelUserOf(userA));
  subOf.set(bearerB, zitadelUserOf(userB));
  subOf.set(portalBearerA, zitadelUserOf(portalUserA.userId));
  subOf.set(portalBearerB, zitadelUserOf(portalUserB.userId));

  routes = listRoutes();
  builders = await loadBuilders();
});

afterAll(async () => {
  await t?.close();
  await appPool?.end();
  await ownerPool?.end();
  if (previousFilesRoot === undefined) delete process.env.FILES_ROOT;
  else process.env.FILES_ROOT = previousFilesRoot;
  if (previousDocsLinkSecret === undefined) delete process.env.DOCS_LINK_SECRET;
  else process.env.DOCS_LINK_SECRET = previousDocsLinkSecret;
  if (filesRoot !== '') await rm(filesRoot, { recursive: true, force: true });
});

interface Mismatch {
  route: string;
  file: string;
  status: number;
  code: string | undefined;
}

const codeOf = (body: unknown): string | undefined => {
  const parsed = ErrorBodySchema.safeParse(body);
  return parsed.success ? parsed.data.error.code : undefined;
};

/** Params per builder, made by S6 and reused by S7. */
const paramsOf = new Map<CrossTenantBuilder, Readonly<Record<string, string>>>();

describe('cross-tenant suite', () => {
  it('the API under test connects as the app role', () => {
    expect(new URL(inject('e2e').databaseUrl).username).toBe('bos_app');
  });

  it('finds the routes and the builder files', () => {
    expect(routes.map(label)).toEqual(
      expect.arrayContaining(['GET /v1/me', 'GET /v1/admin/departments/:id']),
    );
    expect(builders.map((b) => b.file)).toContain(
      joinPath('testing', 'cross-tenant', 'departments.cross-tenant.ts'),
    );
    for (const { builder } of builders) {
      expect(builder.families.length).toBeGreaterThan(0);
      for (const family of builder.families) expect(family.startsWith('/')).toBe(true);
    }
  });

  it("tenant B's Founder is a working user of tenant B", async () => {
    for (const bearer of [bearerB, bearerA]) {
      const me = await t.http().get('/v1/me').set('authorization', bearer);
      expect(me.status, JSON.stringify(me.body)).toBe(200);
      const list = await t.http().get('/v1/admin/departments').set('authorization', bearer);
      expect(list.status, JSON.stringify(list.body)).toBe(200);
    }
  });

  it('R-99: an accountant can read a payment request but cannot create, submit or cancel one', async () => {
    const builder = builders.find((b) => b.builder.families.includes('/v1/payouts'))!.builder;
    const params = await builder.build(ctx);
    const { rows } = await ownerPool.query<{ payment_request_id: string }>(
      'SELECT payment_request_id FROM app.payouts WHERE id = $1',
      [params.id],
    );
    const requestId = rows[0]!.payment_request_id;
    const path = `/v1/payables/payment-requests/${requestId}`;
    const staffOf = async (tenant: typeof ctx.tenantA, role: 'accountant' | 'sales') => {
      const { userId } = await createStaffUser(ownerPool, { ...tenant, roleKeys: [role] });
      const { rows: users } = await ownerPool.query<{ zitadel_user_id: string }>(
        'SELECT zitadel_user_id FROM app.users WHERE id = $1',
        [userId],
      );
      const { rows: orgs } = await ownerPool.query<{ zitadel_org_id: string }>(
        'SELECT zitadel_org_id FROM app.idp_orgs WHERE id = $1',
        [tenant.idpOrgId],
      );
      return (
        'Bearer ' +
        (await t.token(
          { zitadelOrgId: orgs[0]!.zitadel_org_id },
          { userId: users[0]!.zitadel_user_id, roles: [role] },
        ))
      );
    };
    const own = await staffOf(ctx.tenantA, 'accountant');
    const foreign = await staffOf(ctx.tenantB, 'accountant');
    const unrelated = await staffOf(ctx.tenantA, 'sales');
    const read = await t.http().get(path).set('authorization', own);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({ id: requestId, status: 'approved' });
    expect((await t.http().get(path).set('authorization', foreign)).status).toBe(404);
    expect((await t.http().get(path).set('authorization', unrelated)).status).toBe(403);
    for (const write of ['/v1/payables/payment-requests', `${path}/submit`, `${path}/cancel`]) {
      const response = await t
        .http()
        .post(write)
        .set('authorization', own)
        .set('idempotency-key', randomUUID())
        .send({});
      expect(response.status, write).toBe(403);
    }
  });

  it('every addressable route has a builder or is pending', () => {
    const found = builders.map((b) => b.builder);
    console.log(
      'cross-tenant: families with no builder (the pending list): ' +
        JSON.stringify(uncoveredFamilies(sweepRoutes(), found)),
    );
    const problems = checkCoverage(sweepRoutes(), found, CROSS_TENANT_PENDING);
    expect(problems).toEqual([]);
  });

  it('every builder returns a value for each parameter of its routes', async () => {
    for (const { builder } of builders) {
      const params = await builder.build(ctx);
      for (const route of routesOf(builder)) {
        expect(() => fillTemplate(route.template, params)).not.toThrow();
      }
    }
  });

  it('tenant B is refused on every covered route', async () => {
    const mismatches: Mismatch[] = [];
    let sent = 0;
    for (const { file, builder } of builders) {
      const params = await builder.build(ctx);
      paramsOf.set(builder, params);
      for (const route of routesOf(builder)) {
        const path = fillTemplate(route.template, params);
        const body = bodyOf(builder, route, params);
        const authorization = route.template.startsWith('/v1/portal/contracts/')
          ? portalBearerB
          : bearerB;
        const res = await sendAs(
          route,
          path,
          authorization,
          body,
          builder.queries?.[routeKey(route)],
        );
        sent += 1;
        const refused = res.status === 403 || res.status === 404;
        if (!refused || !ErrorBodySchema.safeParse(res.body).success) {
          mismatches.push({
            route: routeKey(route),
            file,
            status: res.status,
            code: codeOf(res.body),
          });
        }
      }
    }
    console.log(
      `cross-tenant: ${sent} routes of ${builders.length} builders refused tenant B; ` +
        `${CROSS_TENANT_PENDING.length} families pending`,
    );
    expect(mismatches).toEqual([]);
  }, 90_000);

  it('tenant A reaches its own record on the control route of every builder', async () => {
    const failures: (Mismatch | string)[] = [];
    for (const { file, builder } of builders) {
      const control =
        builder.controlRoute !== undefined
          ? routesOf(builder).find((r) => routeKey(r) === builder.controlRoute)
          : pickControlRoute(routesOf(builder));
      if (control === undefined) {
        failures.push(`no route for ${file}`);
        continue;
      }
      const params = paramsOf.get(builder) ?? (await builder.build(ctx));
      const path = fillTemplate(control.template, params);
      const body = bodyOf(builder, control, params);
      const authorization = control.template.startsWith('/v1/portal/contracts/')
        ? portalBearerA
        : bearerA;
      const res = await sendAs(
        control,
        path,
        authorization,
        body,
        builder.queries?.[routeKey(control)],
      );
      if (res.status < 200 || res.status > 299) {
        failures.push({
          route: routeKey(control),
          file,
          status: res.status,
          code: codeOf(res.body),
        });
      }
    }
    expect(failures).toEqual([]);
  });
});
