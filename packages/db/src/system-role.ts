// The read-only role `bos_system`: it skips row-level security and may only read the few tables a cross-tenant
// lookup needs (which tenant a sign-in belongs to, which tenants have work). infra/postgres/provision-system-role.sh
// grants exactly SYSTEM_ROLE_SELECT_TABLES; probeSystemRole proves the role on the connection the app will use, and
// the migrate entry runs it before any tenant-policy migration.

export const SYSTEM_ROLE_NAME = 'bos_system';

export const SYSTEM_ROLE_SELECT_TABLES: readonly string[] = [
  'app.tenants',
  'app.organizations',
  'app.idp_orgs',
  'app.users',
  'app.outbox',
  'app.document_versions',
];

export type SystemRoleCheck =
  | 'connect'
  | 'select_grants'
  | 'bypass_rls'
  | 'write_refused'
  | 'no_extra_grant';

export interface SystemRoleProbeResult {
  ok: boolean;
  failures: readonly { check: SystemRoleCheck; detail: string }[];
}

/** Name of the table the probe creates and drops. */
export const SYSTEM_ROLE_PROBE_TABLE = 'app.system_role_probe';

/** Runs on the connection the application will really use for cross-tenant reads. */
export function probeSystemRole(systemUrl: string, ownerUrl: string): Promise<SystemRoleProbeResult> {
  void systemUrl;
  void ownerUrl;
  throw new Error('not implemented');
}

/** File names of migrations not yet applied whose SQL calls app.enable_tenant_rls( on a table that already exists. */
export function pendingTenantPolicyMigrations(
  ownerUrl: string,
  migrationsFolder?: string,
): Promise<readonly string[]> {
  void ownerUrl;
  void migrationsFolder;
  throw new Error('not implemented');
}
