import type pg from 'pg';

import type { ProvisionApi, ProvisionResult } from '../provision-tenant.js';

export const SECOND_TENANT = {
  name: 'Sideline Ventures',
  founderKey: 'founder2',
  adminEmail: 'founder2@dev.bos.test',
  adminGivenName: 'Max',
  adminFamilyName: 'Profit',
  customer: { code: 'CUST-SIDE', legalName: 'Dev Customers Co', nameNorm: 'dev customers' },
} as const;

export interface ProvisionSecondTenantInput {
  api: ProvisionApi;
  projectId: string;
  /** The seed's .dev folder (dirname of BOS_DEV_PERSONAS_FILE). */
  devDir: string;
  /** The persona's password: the one in personas.json, or a new one the persona loop then keeps. */
  founderPassword: string;
  correlationId: string;
}

/** X-T10's provisionTenant for "Sideline Ventures" with founder2 as its dev administrator. Finished steps are skipped. */
export async function provisionSecondTenant(
  _input: ProvisionSecondTenantInput,
): Promise<ProvisionResult> {
  throw new Error('not implemented');
}

export interface TenantFounder {
  zitadelOrgId: string;
  zitadelUserId: string;
  email: string;
  displayName: string;
  role: string;
}

/** The founder's membership and the near-match customer in the tenant of founder.zitadelOrgId. Returns rows written. */
export async function seedSecondTenantRows(
  _pool: pg.Pool,
  _correlationId: string,
  _founder: TenantFounder,
): Promise<number> {
  throw new Error('not implemented');
}
