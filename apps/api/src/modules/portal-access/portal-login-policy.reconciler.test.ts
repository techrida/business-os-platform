import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoreConfig } from '../../platform/config/config';
import type { DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import {
  portalLoginPolicy,
  ZitadelAdminClient,
  ZitadelHttpError,
  ZitadelNotConfiguredError,
} from '../../platform/users/zitadel-admin.client';
import {
  PORTAL_LOGIN_POLICY_JOB,
  PortalLoginPolicyReconciler,
  type CustomerIdpOrg,
  type LoginPolicyStore,
  type RunInTx,
} from './portal-login-policy.reconciler';
import { fakeTenantRunner } from '../../platform/db/test/fake-tenant-runner';

const TX = { marker: 'tx' } as unknown as DbTransaction;
const PORTAL_LOGIN_POLICY = portalLoginPolicy('https://portal.example.test');

const org = (n: number, over: Partial<CustomerIdpOrg> = {}): CustomerIdpOrg => ({
  tenantId: 'tenant-1',
  zitadelOrgId: `zorg-${n}`,
  partyId: `party-${n}`,
  ...over,
});

type PolicyResult = 'created' | 'updated' | 'unchanged' | Error;

function setup(
  opts: {
    orgs?: CustomerIdpOrg[];
    /** What ensureOrgLoginPolicy answers per ZITADEL org id; a missing key means 'unchanged'. */
    policies?: Record<string, PolicyResult>;
    /** The default entity per tenant; a missing tenant has one, `null` means none. */
    entities?: Record<string, string | null>;
    auditError?: Error;
  } = {},
) {
  const calls: string[] = [];
  const scopes: Array<{ scope: TxScope; actor: Actor }> = [];
  const policies = opts.policies ?? {};
  const entities = opts.entities ?? {};
  const store: LoginPolicyStore = {
    customerOrgs: vi.fn(() => Promise.resolve(opts.orgs ?? [])),
    defaultEntityOf: vi.fn((tenantId: string) => {
      calls.push(`defaultEntityOf:${tenantId}`);
      return Promise.resolve(tenantId in entities ? (entities[tenantId] ?? null) : 'entity-1');
    }),
  };
  const zitadel = {
    portalLoginPolicy: () => PORTAL_LOGIN_POLICY,
    ensureOrgLoginPolicy: vi.fn((zitadelOrgId: string) => {
      calls.push(`ensure:${zitadelOrgId}`);
      const result = zitadelOrgId in policies ? policies[zitadelOrgId] : 'unchanged';
      if (result instanceof Error) return Promise.reject(result);
      return Promise.resolve(result as 'created' | 'updated' | 'unchanged');
    }),
  };
  const audit = {
    record: vi.fn((_tx: DbTransaction, _input: unknown) => {
      calls.push('audit');
      return opts.auditError ? Promise.reject(opts.auditError) : Promise.resolve();
    }),
  };
  const runTx: RunInTx = (scope, actor, fn) => {
    scopes.push({ scope, actor });
    return fn(TX);
  };
  const reconciler = new PortalLoginPolicyReconciler(
    store,
    runTx,
    audit,
    zitadel,
    fakeTenantRunner().runner,
  );
  return { reconciler, store, zitadel, audit, calls, scopes };
}

describe('PortalLoginPolicyReconciler', () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('pins the portal policy on the org and audits a change under the system actor', async () => {
    const { reconciler, zitadel, audit, scopes } = setup({
      orgs: [org(1), org(2)],
      policies: { 'zorg-1': 'created', 'zorg-2': 'updated' },
    });

    const result = await reconciler.reconcile();

    expect(result).toEqual({ changed: 2, unchanged: 0, skipped: 0, failed: 0 });
    expect(zitadel.ensureOrgLoginPolicy).toHaveBeenCalledWith('zorg-1', PORTAL_LOGIN_POLICY);
    expect(zitadel.ensureOrgLoginPolicy).toHaveBeenCalledWith('zorg-2', PORTAL_LOGIN_POLICY);
    expect(audit.record.mock.calls).toEqual([
      [
        TX,
        {
          action: 'portal_access.login_policy_pinned',
          entityType: 'customer',
          entityId: 'party-1',
          meta: { zitadelOrgId: 'zorg-1', result: 'created', source: 'reconcile' },
        },
      ],
      [
        TX,
        {
          action: 'portal_access.login_policy_pinned',
          entityType: 'customer',
          entityId: 'party-2',
          meta: { zitadelOrgId: 'zorg-2', result: 'updated', source: 'reconcile' },
        },
      ],
    ]);
    expect(scopes).toHaveLength(2);
    for (const { scope, actor } of scopes) {
      expect(scope).toEqual({ tenantId: 'tenant-1', organizationId: 'entity-1' });
      expect(actor.kind).toBe('system');
      expect(actor.id).toBe(`system:${PORTAL_LOGIN_POLICY_JOB}`);
    }
  });

  it('writes no audit row and opens no transaction for an org that is already pinned', async () => {
    const { reconciler, audit, scopes } = setup({ orgs: [org(1)] });

    const result = await reconciler.reconcile();

    expect(result).toEqual({ changed: 0, unchanged: 1, skipped: 0, failed: 0 });
    expect(audit.record).not.toHaveBeenCalled();
    expect(scopes).toHaveLength(0);
  });

  it('keeps going after an org fails, and logs only its id and the error name', async () => {
    const error = vi.spyOn(Logger.prototype, 'error');
    const { reconciler, calls, audit } = setup({
      orgs: [org(1), org(2), org(3)],
      policies: {
        'zorg-1': 'updated',
        'zorg-2': new ZitadelHttpError('/management/v1/policies/login', 500, 'secret detail'),
        'zorg-3': 'created',
      },
    });

    const result = await reconciler.reconcile();

    expect(result).toEqual({ changed: 2, unchanged: 0, skipped: 0, failed: 1 });
    expect(calls.filter((c) => c.startsWith('ensure:'))).toEqual([
      'ensure:zorg-1',
      'ensure:zorg-2',
      'ensure:zorg-3',
    ]);
    expect(audit.record).toHaveBeenCalledTimes(2);
    const logged = error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('zorg-2');
    expect(logged).toContain('ZitadelHttpError');
    expect(logged).not.toContain('secret detail');
  });

  it('counts an org as failed when its audit write fails, and goes on', async () => {
    const { reconciler, zitadel } = setup({
      orgs: [org(1), org(2)],
      policies: { 'zorg-1': 'created', 'zorg-2': 'created' },
      auditError: new Error('audit down'),
    });

    const result = await reconciler.reconcile();

    expect(result).toEqual({ changed: 0, unchanged: 0, skipped: 0, failed: 2 });
    expect(zitadel.ensureOrgLoginPolicy).toHaveBeenCalledTimes(2);
  });

  it('stops the whole run with one warning when ZITADEL is not configured', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const { reconciler, zitadel, audit } = setup({
      orgs: [org(1), org(2), org(3)],
      policies: { 'zorg-1': new ZitadelNotConfiguredError() },
    });

    const result = await reconciler.reconcile();

    expect(result).toEqual({ changed: 0, unchanged: 0, skipped: 0, failed: 0 });
    expect(zitadel.ensureOrgLoginPolicy).toHaveBeenCalledTimes(1);
    expect(audit.record).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('skips an org whose tenant has no default entity without calling ZITADEL', async () => {
    const { reconciler, zitadel, store, audit } = setup({
      orgs: [org(1, { tenantId: 'tenant-empty' }), org(2, { tenantId: 'tenant-empty' }), org(3)],
      entities: { 'tenant-empty': null },
      policies: { 'zorg-3': 'updated' },
    });

    const result = await reconciler.reconcile();

    expect(result).toEqual({ changed: 1, unchanged: 0, skipped: 2, failed: 0 });
    expect(zitadel.ensureOrgLoginPolicy).toHaveBeenCalledTimes(1);
    expect(zitadel.ensureOrgLoginPolicy).toHaveBeenCalledWith('zorg-3', PORTAL_LOGIN_POLICY);
    expect(audit.record).toHaveBeenCalledTimes(1);
    // One lookup per tenant per run, not per org.
    expect(store.defaultEntityOf).toHaveBeenCalledTimes(2);
  });

  it('does not block boot: onApplicationBootstrap returns at once and a failed run is caught', async () => {
    const error = vi.spyOn(Logger.prototype, 'error');
    const { reconciler, store } = setup();
    let release: () => void = () => undefined;
    store.customerOrgs = vi.fn(
      () =>
        new Promise<CustomerIdpOrg[]>((_resolve, reject) => {
          release = () => reject(new Error('db down'));
        }),
    );

    expect(reconciler.onApplicationBootstrap()).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(String(error.mock.calls[0]?.[0])).toContain('Error');
  });
});

// The upgrade path for live instances: portal orgs pinned before the policy carried defaultRedirectUri get it on the
// next worker boot. Driven through the real ZitadelAdminClient with fetch stubbed, so the compare-and-write is the
// client's own and the patch is the one built from PORTAL_PUBLIC_URL.
describe('PortalLoginPolicyReconciler with the real ZITADEL client (portal redirect)', () => {
  const PORTAL = 'https://portal.example.test/';
  /** A custom portal org policy as GetLoginPolicy answers it (protobuf JSON omits false and empty strings). */
  const pinned = (extra: Record<string, unknown> = {}) => ({
    policy: {
      isDefault: false,
      allowUsernamePassword: true,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      ...extra,
    },
  });
  let writes: Array<{ method: string; orgId: string | undefined; body: Record<string, unknown> }>;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    writes = [];
    const policies: Record<string, unknown> = {
      'zorg-missing': pinned(),
      'zorg-other': pinned({ defaultRedirectUri: 'https://app.example.test/' }),
      'zorg-equal': pinned({ defaultRedirectUri: PORTAL }),
    };
    vi.stubGlobal(
      'fetch',
      (_url: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
        const orgId = init.headers['x-zitadel-orgid'];
        if (init.method !== 'GET') {
          writes.push({
            method: init.method,
            orgId,
            body: JSON.parse(init.body ?? '{}') as Record<string, unknown>,
          });
        }
        const body = init.method === 'GET' ? policies[orgId ?? ''] : {};
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('writes the portal URL into a policy that lacks it or names another, and leaves an equal one alone', async () => {
    const zitadel = new ZitadelAdminClient({
      ZITADEL_API_URL: 'http://zitadel.test',
      ZITADEL_PROVISIONER_TOKEN: 'pat',
      PORTAL_PUBLIC_URL: 'https://portal.example.test',
    } as CoreConfig);
    const store: LoginPolicyStore = {
      customerOrgs: () =>
        Promise.resolve([
          org(1, { zitadelOrgId: 'zorg-missing' }),
          org(2, { zitadelOrgId: 'zorg-other', kind: 'vendor' }),
          org(3, { zitadelOrgId: 'zorg-equal' }),
        ]),
      defaultEntityOf: () => Promise.resolve('entity-1'),
    };
    const audit = { record: vi.fn(() => Promise.resolve()) };
    const runTx: RunInTx = (_scope, _actor, fn) => fn(TX);

    const result = await new PortalLoginPolicyReconciler(
      store,
      runTx,
      audit,
      zitadel,
      fakeTenantRunner().runner,
    ).reconcile();

    expect(result).toEqual({ changed: 2, unchanged: 1, skipped: 0, failed: 0 });
    expect(writes.map((w) => [w.method, w.orgId, w.body.defaultRedirectUri])).toEqual([
      ['PUT', 'zorg-missing', PORTAL],
      ['PUT', 'zorg-other', PORTAL],
    ]);
    // The rest of the portal policy rides along unchanged.
    expect(writes[0]?.body).toMatchObject({
      allowUsernamePassword: true,
      allowRegister: false,
      forceMfa: false,
      forceMfaLocalOnly: false,
      passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
    });
    expect(audit.record).toHaveBeenCalledTimes(2);
  });

  it('reconciles an existing forced-MFA portal org to the no-mandatory-MFA policy', async () => {
    const forced = {
      policy: {
        isDefault: false,
        allowUsernamePassword: true,
        forceMfa: true,
        forceMfaLocalOnly: false,
        mfaInitSkipLifetime: '0s',
        passwordlessType: 'PASSWORDLESS_TYPE_NOT_ALLOWED',
        defaultRedirectUri: PORTAL,
      },
    };
    const policies: Record<string, unknown> = { 'zorg-forced': forced };
    vi.stubGlobal(
      'fetch',
      (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
        const orgId = init.headers['x-zitadel-orgid'] ?? '';
        if (init.method !== 'GET') {
          writes.push({
            method: init.method,
            orgId,
            body: JSON.parse(init.body ?? '{}') as Record<string, unknown>,
          });
        }
        const body = init.method === 'GET' ? policies[orgId] : {};
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      },
    );
    const zitadel = new ZitadelAdminClient({
      ZITADEL_API_URL: 'http://zitadel.test',
      ZITADEL_PROVISIONER_TOKEN: 'pat',
      PORTAL_PUBLIC_URL: 'https://portal.example.test',
    } as CoreConfig);
    const store: LoginPolicyStore = {
      customerOrgs: () => Promise.resolve([org(1, { zitadelOrgId: 'zorg-forced' })]),
      defaultEntityOf: () => Promise.resolve('entity-1'),
    };
    const audit = { record: vi.fn(() => Promise.resolve()) };
    const runTx: RunInTx = (_scope, _actor, fn) => fn(TX);

    const result = await new PortalLoginPolicyReconciler(
      store,
      runTx,
      audit,
      zitadel,
      fakeTenantRunner().runner,
    ).reconcile();

    expect(result).toEqual({ changed: 1, unchanged: 0, skipped: 0, failed: 0 });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      method: 'PUT',
      orgId: 'zorg-forced',
      body: {
        forceMfa: false,
        forceMfaLocalOnly: false,
        passwordlessType: 'PASSWORDLESS_TYPE_ALLOWED',
      },
    });
  });
});
