import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { PORTAL_ROLE_KEYS } from '@bos/contracts';

import { PgTenancyStore, type PgConnect, type TenancyStore } from './index.js';
import { PROJECT_ROLES } from './personas.js';
import type { ZitadelApi, ZitadelInviteApi } from './zitadel-client.js';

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
  _deps: ProvisionDeps,
  _input: ProvisionInput,
): Promise<ProvisionResult> {
  throw new Error('not implemented');
}

export class PgProvisionStore extends PgTenancyStore implements ProvisionStore {
  constructor(
    private readonly open: PgConnect,
    private readonly openApp: PgConnect,
  ) {
    super(open);
  }

  static fromUrls(_ownerUrl: string, _appUrl: string): PgProvisionStore {
    throw new Error('not implemented');
  }

  async idpOrgOwner(
    _zitadelOrgId: string,
  ): Promise<{ tenantId: string; kind: string } | undefined> {
    throw new Error('not implemented');
  }

  async staffOrgOf(_tenantId: string): Promise<string | undefined> {
    throw new Error('not implemented');
  }

  async defaultEntityId(_tenantId: string): Promise<string | undefined> {
    throw new Error('not implemented');
  }

  async smoke(_tenantId: string): Promise<string[]> {
    throw new Error('not implemented');
  }

  async recordProvisioned(
    _tenantId: string,
    _organizationId: string,
    _after: Readonly<Record<string, string>>,
    _correlationId: string,
  ): Promise<boolean> {
    throw new Error('not implemented');
  }
}

export async function main(_argv?: readonly string[]): Promise<number> {
  throw new Error('not implemented');
}
