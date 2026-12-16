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

export function parseProvisionArgs(_argv: readonly string[]): ProvisionArgs | { error: string } {
  throw new Error('not implemented');
}

export function tenantSlug(_name: string): string {
  throw new Error('not implemented');
}

export function entityCodeFor(_name: string): string {
  throw new Error('not implemented');
}

export function staffOrgName(_name: string): string {
  throw new Error('not implemented');
}

export function defaultStatePath(_runtimeDir: string, _name: string): string {
  throw new Error('not implemented');
}

export function fileStateStore(_path: string): StateStore {
  throw new Error('not implemented');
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
