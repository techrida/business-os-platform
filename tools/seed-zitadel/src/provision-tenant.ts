import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { PORTAL_ROLE_KEYS } from '@bos/contracts';
import pg from 'pg';

import { FIRST_ADMIN_ROLE, STAFF_LOGIN_POLICY } from './bootstrap-prod.js';
import {
  API_ENV_FILE,
  FOUNDER_ORG_ROLE,
  PgTenancyStore,
  type PgConnect,
  type TenancyStore,
} from './index.js';
import { DevDir, parseEnv } from './outputs.js';
import { PROJECT_ROLES } from './personas.js';
import {
  ZitadelClient,
  createFetchTransport,
  createInternalHttpTransport,
  type ZitadelApi,
  type ZitadelInviteApi,
} from './zitadel-client.js';

/** The ledger's step names, in run order (names/platform/api.md:1007). */
export const PROVISION_STEPS = [
  'tenant',
  'legal_entity',
  'zitadel_org',
  'roles',
  'workflows',
  'number_series',
  'tax_codes',
  'peg_rate',
  'admin_invite',
  'smoke',
] as const;
export type ProvisionStep = (typeof PROVISION_STEPS)[number];

/** The state file (names/platform/keys.md:718). Written after every finished step. */
export interface ProvisionState {
  name: string;
  adminEmail: string;
  tenantId: string | null;
  steps: Partial<Record<ProvisionStep, 'done'>>;
}

export interface ProvisionInput {
  /** Company name, trimmed, 2 to 100 characters. */
  name: string;
  /** Lower-cased email of the first administrator. */
  adminEmail: string;
  adminGivenName: string;
  adminFamilyName: string;
  /**
   * Dev seed only (X-U07): create the administrator with this username and password, verified, instead of
   * inviting them. The command line never sets it.
   */
  devAdmin?: { username: string; password: string };
}

/** The ZITADEL calls provisioning makes. Never an instance (IAM) membership. */
export type ProvisionApi = Pick<
  ZitadelApi,
  | 'findOrgByName'
  | 'createOrg'
  | 'listProjectGrants'
  | 'createProjectGrant'
  | 'updateProjectGrant'
  | 'ensureOrgLoginPolicy'
  | 'findUser'
  | 'createHumanUser'
  | 'findAuthorization'
  | 'createAuthorization'
  | 'updateAuthorization'
  | 'listOrgMemberRoles'
  | 'addOrgMember'
> &
  ZitadelInviteApi;

export interface ProvisionStore extends Pick<TenancyStore, 'upsertTenancy' | 'seedKernel'> {
  /** The tenant and kind an IdP org row already has, or undefined. Owner role. */
  idpOrgOwner(zitadelOrgId: string): Promise<{ tenantId: string; kind: string } | undefined>;
  /** The ZITADEL org id of the tenant's staff IdP org, or undefined. Owner role. */
  staffOrgOf(tenantId: string): Promise<string | undefined>;
  /** The id of the tenant's default legal entity, or undefined. Owner role. */
  defaultEntityId(tenantId: string): Promise<string | undefined>;
  /** Reads as the app role (RLS on). Returns the problems found; [] means the tenant is isolated. */
  smoke(tenantId: string): Promise<string[]>;
  /** Writes `tenant.provisioned` once; false when the tenant already has one. Owner role. */
  recordProvisioned(
    tenantId: string,
    organizationId: string,
    after: Readonly<Record<string, string>>,
    correlationId: string,
  ): Promise<boolean>;
}

export interface StateStore {
  read(): Promise<ProvisionState | undefined>;
  write(state: ProvisionState): Promise<void>;
}

export interface ProvisionDeps {
  api: ProvisionApi;
  store: ProvisionStore;
  state: StateStore;
  /** The BOS project id (`OIDC_AUDIENCE` of zitadel.env). */
  projectId: string;
  /** Origin of the sign-in pages, for the invite link: `https://<auth host>`. */
  loginOrigin: string;
  correlationId: string;
  log: (line: string) => void;
  /** Tests only: called before a step that is not done yet; a throw counts as that step failing. */
  beforeStep?: (step: ProvisionStep) => void | Promise<void>;
}

export interface ProvisionResult {
  tenantId: string;
  /** The default legal entity of the new tenant. */
  organizationId: string;
  zitadelOrgId: string;
  /** The steps this run did (finished steps of earlier runs are not listed). */
  ran: ProvisionStep[];
}

export class ProvisionStepError extends Error {
  constructor(
    readonly step: ProvisionStep,
    readonly reason: string,
  ) {
    super(reason);
    this.name = 'ProvisionStepError';
  }
}

/** The state file belongs to another company or address. The command exits 2. */
export class ProvisionStateMismatchError extends Error {}

export type ProvisionArgs = {
  name: string;
  adminEmail: string;
  statePath: string | undefined;
  adminGivenName: string | undefined;
  adminFamilyName: string | undefined;
};

export const TENANT_STAFF_ROLES: readonly string[] = PROJECT_ROLES.filter(
  (role) => !PORTAL_ROLE_KEYS.includes(role),
);
export const PROVISION_ACTOR_ID = 'system:provision-tenant';

const SMOKE_TABLES = [
  'app.organizations',
  'app.role_permissions',
  'app.workflow_definitions',
  'app.tax_codes',
] as const;

export function parseProvisionArgs(argv: readonly string[]): ProvisionArgs | { error: string } {
  const values: Partial<Record<ValueFlag, string>> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === '--help') continue;
    if (!isValueFlag(arg)) return { error: `unknown argument ${arg}` };
    if (values[arg] !== undefined) return { error: `${arg} given twice` };
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) return { error: `${arg} needs a value` };
    values[arg] = next;
    index += 1;
  }
  const rawName = values['--name'];
  const rawEmail = values['--admin-email'];
  if (rawName === undefined || rawEmail === undefined) {
    return { error: '--name and --admin-email are required' };
  }
  const name = rawName.trim();
  if (name.length < 2 || name.length > 100) {
    return { error: '--name must be 2 to 100 characters' };
  }
  const adminEmail = rawEmail.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adminEmail)) {
    return { error: '--admin-email is not an email address' };
  }
  return {
    name,
    adminEmail,
    statePath: values['--state'],
    adminGivenName: values['--admin-given-name'],
    adminFamilyName: values['--admin-family-name'],
  };
}

type ValueFlag =
  | '--name'
  | '--admin-email'
  | '--state'
  | '--admin-given-name'
  | '--admin-family-name';

const VALUE_FLAGS: readonly ValueFlag[] = [
  '--name',
  '--admin-email',
  '--state',
  '--admin-given-name',
  '--admin-family-name',
];

const isValueFlag = (arg: string): arg is ValueFlag =>
  (VALUE_FLAGS as readonly string[]).includes(arg);

export function tenantSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug.length === 0 ? 'company' : slug;
}

export function entityCodeFor(name: string): string {
  const words = name.split(/[^A-Za-z]+/).filter((word) => word.length > 0);
  const [first] = words;
  if (first === undefined) return 'CO';
  const code =
    words.length >= 2
      ? words
          .slice(0, 4)
          .map((word) => word.charAt(0).toUpperCase())
          .join('')
      : first.slice(0, 3).toUpperCase();
  return code.length < 2 ? 'CO' : code;
}

export function staffOrgName(name: string): string {
  return `${name} Staff`;
}

export function defaultStatePath(runtimeDir: string, name: string): string {
  return join(runtimeDir, `provision-${tenantSlug(name)}.json`);
}

export function fileStateStore(path: string): StateStore {
  return {
    async read() {
      try {
        const text = await readFile(path, 'utf8');
        return JSON.parse(text) as ProvisionState;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
      }
    },
    async write(state) {
      const temp = `${path}.tmp`;
      await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      await rename(temp, path);
    },
  };
}

export async function provisionTenant(
  deps: ProvisionDeps,
  input: ProvisionInput,
): Promise<ProvisionResult> {
  const loaded = await deps.state.read();
  if (loaded && (loaded.name !== input.name || loaded.adminEmail !== input.adminEmail)) {
    throw new ProvisionStateMismatchError(
      'state file belongs to ' +
        loaded.name +
        ' <' +
        loaded.adminEmail +
        '>; pass --state with another file',
    );
  }
  const state: ProvisionState = loaded ?? {
    name: input.name,
    adminEmail: input.adminEmail,
    tenantId: null,
    steps: {},
  };
  const orgName = staffOrgName(input.name);
  const entity = {
    code: entityCodeFor(input.name),
    name: input.name,
    legalName: input.name,
  };
  const ran: ProvisionStep[] = [];
  let zitadelOrgId: string | undefined;

  const tenantIdOf = (): string => {
    if (!state.tenantId) throw new Error('the state file has no tenant id');
    return state.tenantId;
  };

  const adminInvite = async (tenantId: string): Promise<void> => {
    zitadelOrgId ??= await deps.store.staffOrgOf(tenantId);
    if (!zitadelOrgId) throw new Error('the tenant has no staff org; run again');
    const username = input.devAdmin?.username ?? input.adminEmail;
    let user = await deps.api.findUser(zitadelOrgId, username);
    let userId: string;
    if (user) {
      userId = user.id;
    } else if (input.devAdmin) {
      user = await deps.api.createHumanUser({
        orgId: zitadelOrgId,
        username,
        email: input.adminEmail,
        givenName: input.adminGivenName,
        familyName: input.adminFamilyName,
        password: input.devAdmin.password,
      });
      userId = user.id;
    } else {
      userId = await deps.api.createInvitedHuman({
        orgId: zitadelOrgId,
        email: input.adminEmail,
        givenName: input.adminGivenName,
        familyName: input.adminFamilyName,
      });
    }
    const auth = await deps.api.findAuthorization(userId, deps.projectId);
    if (!auth) {
      await deps.api.createAuthorization(userId, deps.projectId, zitadelOrgId, [FIRST_ADMIN_ROLE]);
    } else if (!auth.roleKeys.includes(FIRST_ADMIN_ROLE)) {
      await deps.api.updateAuthorization(auth.id, [...auth.roleKeys, FIRST_ADMIN_ROLE]);
    }
    const memberRoles = await deps.api.listOrgMemberRoles(zitadelOrgId, userId);
    if (memberRoles === undefined) {
      await deps.api.addOrgMember(zitadelOrgId, userId, [FOUNDER_ORG_ROLE]);
    } else if (!memberRoles.includes(FOUNDER_ORG_ROLE)) {
      deps.log(
        `warning: ${username} is a member of ${orgName} without ${FOUNDER_ORG_ROLE}; add it in the ZITADEL console`,
      );
    }
    if (!input.devAdmin) {
      await deps.api.sendInviteCode(userId, deps.loginOrigin);
    }
  };

  const roles = async (tenantId: string): Promise<void> => {
    zitadelOrgId ??= await deps.store.staffOrgOf(tenantId);
    if (!zitadelOrgId) throw new Error('the tenant has no staff org; run again');
    await deps.store.seedKernel(zitadelOrgId, deps.correlationId);
    state.steps.roles = 'done';
    state.steps.workflows = 'done';
    state.steps.tax_codes = 'done';
    state.steps.peg_rate = 'done';
  };

  const runStep = async (step: ProvisionStep): Promise<void> => {
    switch (step) {
      case 'tenant': {
        if (state.tenantId) return;
        const found = await deps.api.findOrgByName(orgName);
        if (found) {
          const owner = await deps.store.idpOrgOwner(found);
          if (owner) {
            throw new Error(
              `ZITADEL organisation "${orgName}" already belongs to tenant ${owner.tenantId}. If it is the company of an earlier run whose progress file was lost, recreate that file with this tenant id (shape in section 7a); otherwise choose another --name`,
            );
          }
        }
        state.tenantId = randomUUID();
        return;
      }
      case 'legal_entity': {
        const tenantId = tenantIdOf();
        await deps.store.upsertTenancy({ tenantId, entity, idpOrgs: [] }, deps.correlationId);
        return;
      }
      case 'zitadel_org': {
        const tenantId = tenantIdOf();
        zitadelOrgId =
          (await deps.api.findOrgByName(orgName)) ?? (await deps.api.createOrg(orgName));
        const owner = await deps.store.idpOrgOwner(zitadelOrgId);
        if (owner && (owner.tenantId !== tenantId || owner.kind !== 'staff')) {
          throw new Error(
            `ZITADEL organisation "${orgName}" already belongs to another company; choose another --name`,
          );
        }
        const grant = (await deps.api.listProjectGrants(deps.projectId)).find(
          (candidate) => candidate.grantedOrgId === zitadelOrgId,
        );
        if (!grant) {
          await deps.api.createProjectGrant(deps.projectId, zitadelOrgId, [
            ...TENANT_STAFF_ROLES,
          ]);
        } else if (TENANT_STAFF_ROLES.some((role) => !grant.roleKeys.includes(role))) {
          const union = [...new Set([...grant.roleKeys, ...TENANT_STAFF_ROLES])].sort();
          await deps.api.updateProjectGrant(deps.projectId, zitadelOrgId, union);
        }
        await deps.api.ensureOrgLoginPolicy(zitadelOrgId, STAFF_LOGIN_POLICY);
        await deps.store.upsertTenancy(
          {
            tenantId,
            entity,
            idpOrgs: [{ zitadelOrgId, kind: 'staff', name: orgName, party: null }],
          },
          deps.correlationId,
        );
        return;
      }
      case 'roles':
      case 'workflows':
      case 'tax_codes':
      case 'peg_rate': {
        await roles(tenantIdOf());
        return;
      }
      case 'number_series': {
        deps.log('number_series: created by the app on first use');
        return;
      }
      case 'admin_invite': {
        await adminInvite(tenantIdOf());
        return;
      }
      case 'smoke': {
        const tenantId = tenantIdOf();
        const problems = await deps.store.smoke(tenantId);
        if (problems.length > 0) {
          throw new Error(`isolation check failed: ${problems.join('; ')}`);
        }
        const organizationId = await deps.store.defaultEntityId(tenantId);
        zitadelOrgId ??= await deps.store.staffOrgOf(tenantId);
        if (!organizationId || !zitadelOrgId) {
          throw new Error('the tenant has no staff org or no default entity');
        }
        await deps.store.recordProvisioned(
          tenantId,
          organizationId,
          { name: input.name, zitadelOrgId },
          deps.correlationId,
        );
        return;
      }
    }
  };

  for (const step of PROVISION_STEPS) {
    if (state.steps[step] === 'done') {
      deps.log(`${step}: already done`);
      continue;
    }
    try {
      await deps.beforeStep?.(step);
      await runStep(step);
    } catch (error) {
      if (error instanceof ProvisionStepError) throw error;
      throw new ProvisionStepError(step, error instanceof Error ? error.message : String(error));
    }
    state.steps[step] = 'done';
    await deps.state.write(state);
    ran.push(step);
    deps.log(`${step}: done`);
  }

  const tenantId = state.tenantId;
  if (!tenantId) {
    throw new ProvisionStepError('smoke', 'the tenant has no staff org or no default entity');
  }
  zitadelOrgId ??= await deps.store.staffOrgOf(tenantId);
  const organizationId = await deps.store.defaultEntityId(tenantId);
  if (!organizationId || !zitadelOrgId) {
    throw new ProvisionStepError('smoke', 'the tenant has no staff org or no default entity');
  }
  return { tenantId, organizationId, zitadelOrgId, ran };
}

export class PgProvisionStore extends PgTenancyStore implements ProvisionStore {
  constructor(
    private readonly open: PgConnect,
    private readonly openApp: PgConnect,
  ) {
    super(open);
  }

  static fromUrls(ownerUrl: string, appUrl: string): PgProvisionStore {
    const connectTo =
      (connectionString: string): PgConnect =>
      async () => {
        const client = new pg.Client({ connectionString });
        await client.connect();
        return { client, close: () => client.end() };
      };
    return new PgProvisionStore(connectTo(ownerUrl), connectTo(appUrl));
  }

  async idpOrgOwner(
    zitadelOrgId: string,
  ): Promise<{ tenantId: string; kind: string } | undefined> {
    const { client, close } = await this.open();
    try {
      const result = await client.query<{ tenant_id: string; kind: string }>(
        'SELECT tenant_id, kind FROM app.idp_orgs WHERE zitadel_org_id = $1',
        [zitadelOrgId],
      );
      const row = result.rows[0];
      return row ? { tenantId: row.tenant_id, kind: row.kind } : undefined;
    } finally {
      await close();
    }
  }

  async staffOrgOf(tenantId: string): Promise<string | undefined> {
    const { client, close } = await this.open();
    try {
      const result = await client.query<{ zitadel_org_id: string }>(
        "SELECT zitadel_org_id FROM app.idp_orgs WHERE tenant_id = $1 AND kind = 'staff' ORDER BY zitadel_org_id LIMIT 1",
        [tenantId],
      );
      return result.rows[0]?.zitadel_org_id;
    } finally {
      await close();
    }
  }

  async defaultEntityId(tenantId: string): Promise<string | undefined> {
    const { client, close } = await this.open();
    try {
      const result = await client.query<{ id: string }>(
        'SELECT id FROM app.organizations WHERE tenant_id = $1 AND is_default',
        [tenantId],
      );
      return result.rows[0]?.id;
    } finally {
      await close();
    }
  }

  async smoke(tenantId: string): Promise<string[]> {
    const problems: string[] = [];
    const app = await this.openApp();
    try {
      await app.client.query('BEGIN');
      try {
        await app.client.query("SELECT set_config('bos.tenant_id', $1, true)", [tenantId]);
        for (const table of SMOKE_TABLES) {
          const result = await app.client.query<{ own: number; other: number }>(
            `SELECT count(*) FILTER (WHERE tenant_id = $1)::int AS own, count(*) FILTER (WHERE tenant_id <> $1)::int AS other FROM ${table}`,
            [tenantId],
          );
          const own = result.rows[0]?.own ?? 0;
          const other = result.rows[0]?.other ?? 0;
          if (own === 0) problems.push(`${table}: the new tenant sees none of its own rows`);
          if (other > 0) {
            problems.push(`${table}: the new tenant sees ${other} rows of another tenant`);
          }
        }
      } finally {
        await app.client.query('ROLLBACK');
      }
      await app.client.query('BEGIN');
      try {
        const result = await app.client.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM app.organizations',
        );
        const n = result.rows[0]?.n ?? 0;
        if (n > 0) {
          problems.push(`app.organizations: a connection with no tenant sees ${n} rows`);
        }
      } finally {
        await app.client.query('ROLLBACK');
      }
    } finally {
      await app.close();
    }

    const owner = await this.open();
    let otherTenant: string | undefined;
    try {
      const result = await owner.client.query<{ id: string }>(
        'SELECT id FROM app.tenants WHERE id <> $1 ORDER BY created_at, id LIMIT 1',
        [tenantId],
      );
      otherTenant = result.rows[0]?.id;
    } finally {
      await owner.close();
    }

    if (otherTenant) {
      const otherApp = await this.openApp();
      try {
        await otherApp.client.query('BEGIN');
        try {
          await otherApp.client.query("SELECT set_config('bos.tenant_id', $1, true)", [
            otherTenant,
          ]);
          const result = await otherApp.client.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM app.organizations WHERE tenant_id = $1',
            [tenantId],
          );
          const n = result.rows[0]?.n ?? 0;
          if (n > 0) {
            problems.push(`app.organizations: tenant ${otherTenant} sees the new tenant`);
          }
        } finally {
          await otherApp.client.query('ROLLBACK');
        }
      } finally {
        await otherApp.close();
      }
    }
    return problems;
  }

  async recordProvisioned(
    tenantId: string,
    organizationId: string,
    after: Readonly<Record<string, string>>,
    correlationId: string,
  ): Promise<boolean> {
    const { client, close } = await this.open();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        "SELECT 1 FROM audit.audit_events WHERE tenant_id = $1 AND action = 'tenant.provisioned' LIMIT 1",
        [tenantId],
      );
      if (existing.rows.length > 0) {
        await client.query('ROLLBACK');
        return false;
      }
      await client.query(
        `SELECT set_config('bos.tenant_id', $1, true),
                set_config('bos.organization_id', $2, true),
                set_config('bos.actor_kind', $3, true),
                set_config('bos.actor_id', $4, true),
                set_config('bos.correlation_id', $5, true),
                set_config('bos.ip', $6, true),
                set_config('bos.user_agent', $7, true)`,
        [tenantId, organizationId, 'system', PROVISION_ACTOR_ID, correlationId, '', ''],
      );
      await client.query(
        "SELECT audit.record('tenant.provisioned', 'tenant', $1, NULL, $2::jsonb, NULL)",
        [tenantId, JSON.stringify(after)],
      );
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      await close();
    }
  }
}

const USAGE_LINE =
  'usage: provision-tenant --name "<company>" --admin-email <address> [--state <file>] [--admin-given-name <text>] [--admin-family-name <text>]';

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  if (argv.includes('--help')) {
    console.log(USAGE_LINE);
    return 0;
  }
  const args = parseProvisionArgs(argv);
  if ('error' in args) {
    console.error(`provision-tenant: ${args.error}`);
    console.error(USAGE_LINE);
    return 2;
  }

  const env = process.env;
  const runtimeDir = env['BOS_RUNTIME_DIR'];
  if (!runtimeDir) {
    console.error('provision-tenant: missing environment variable BOS_RUNTIME_DIR');
    return 2;
  }
  const issuerRaw = env['OIDC_ISSUER'];
  if (!issuerRaw) {
    console.error('provision-tenant: missing environment variable OIDC_ISSUER');
    return 2;
  }
  const ownerUrl = env['DATABASE_MIGRATE_URL'];
  if (!ownerUrl) {
    console.error('provision-tenant: missing environment variable DATABASE_MIGRATE_URL');
    return 2;
  }
  const appUrl = env['DATABASE_URL'];
  if (!appUrl) {
    console.error('provision-tenant: missing environment variable DATABASE_URL');
    return 2;
  }

  const files = new DevDir(runtimeDir);
  const projectId = parseEnv(await files.read('zitadel.env'))['OIDC_AUDIENCE'];
  if (!projectId) {
    console.error(
      'provision-tenant: OIDC_AUDIENCE not found in zitadel.env under BOS_RUNTIME_DIR; run the seed or bootstrap-prod first',
    );
    return 2;
  }
  const token = parseEnv(await files.read(API_ENV_FILE))['ZITADEL_PROVISIONER_TOKEN'];
  if (!token) {
    console.error(
      `provision-tenant: ZITADEL_PROVISIONER_TOKEN not found in ${API_ENV_FILE} under BOS_RUNTIME_DIR; run the seed or bootstrap-prod first`,
    );
    return 2;
  }

  const issuer = issuerRaw.replace(/\/+$/, '');
  const hostHeaderEnv = env['ZITADEL_HOST_HEADER'];
  const hostHeader = hostHeaderEnv || new URL(issuer).hostname;
  const internalUrl = env['ZITADEL_INTERNAL_URL'];
  const transport = internalUrl
    ? createInternalHttpTransport(internalUrl, token, hostHeader)
    : createFetchTransport((env['ZITADEL_API_URL'] ?? issuer).replace(/\/+$/, ''), token);
  const api = new ZitadelClient({ transport, baseUrl: issuer });
  const loginOrigin = hostHeaderEnv ? `https://${hostHeaderEnv}` : new URL(issuer).origin;
  const statePath = args.statePath ?? defaultStatePath(runtimeDir, args.name);
  const localPart = args.adminEmail.split('@')[0] ?? '';

  try {
    let result: ProvisionResult | undefined;
    await files.withBootstrapLock(async () => {
      result = await provisionTenant(
        {
          api,
          store: PgProvisionStore.fromUrls(ownerUrl, appUrl),
          state: fileStateStore(statePath),
          projectId,
          loginOrigin,
          correlationId: `provision-tenant:${randomUUID()}`,
          log: (line) => console.log(line),
        },
        {
          name: args.name,
          adminEmail: args.adminEmail,
          adminGivenName: args.adminGivenName ?? localPart.slice(0, 50),
          adminFamilyName: args.adminFamilyName ?? 'Admin',
        },
      );
    });
    if (!result) throw new Error('provision-tenant produced no result');
    console.log(`tenant ${result.tenantId} ready; invitation sent to ${args.adminEmail}`);
    return 0;
  } catch (error) {
    if (error instanceof ProvisionStepError) {
      console.error(
        `provision-tenant failed at step ${error.step}: ${error.reason}. Fix the cause and run the same command again; finished steps are skipped.`,
      );
      return 1;
    }
    if (error instanceof ProvisionStateMismatchError) {
      console.error(`provision-tenant: ${error.message}`);
      return 2;
    }
    console.error(
      `provision-tenant failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(
        `provision-tenant failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    });
}
