import type { DbHandle } from '@bos/db';

export class DemoDataError extends Error {}
export type Pool = DbHandle['pool'];
export type PoolClient = NonNullable<Parameters<Parameters<Pool['connect']>[0]>[1]>;

/** Persona keys the command acts as. */
export type DemoActor = 'founder' | 'sales' | 'accountant' | 'finance' | 'finance2';

export interface DemoUser {
  userId: string;
  zitadelUserId: string;
  idpOrgId: string;
  departmentId: string | null;
  roles: string[];
}

export interface DemoTarget {
  tenantId: string;
  organizationId: string;
  users: Record<DemoActor, DemoUser>;
  /** The dev customer (party code CUST-DEV, app.customers row of db-seed.ts:822-838). */
  customers: { dev: string };
  /** The VAT13 tax code in force. */
  vatTaxCodeId: string;
  /** organizations.created_at of the demo company: the fixed end of the history. */
  anchor: Date;
}

/** A stable uuid from the tenant and a key (copy of perfId, company.ts:12-15, prefix 'bos-demo-v1:' + tenantId + ':'). */
export function demoId(_tenantId: string, _key: string): string {
  throw new Error('not implemented');
}

/** Throws DemoDataError unless BOS_DEMO_SEED is '1', NODE_ENV is development or test, and the host is local. */
export function assertDemoDatabase(_url: string, _env: NodeJS.ProcessEnv): void {
  throw new Error('not implemented');
}

/** Finds the first demo tenant by the founder persona's email. */
export async function resolveDemoTarget(_pool: Pool): Promise<DemoTarget> {
  throw new Error('not implemented');
}

/** One transaction with the seed actor 'demo-data' set (copy of company.ts:68-90 without the database-name check). */
export async function demoTx<T>(
  _pool: Pool,
  _target: Pick<DemoTarget, 'tenantId' | 'organizationId'>,
  _fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  throw new Error('not implemented');
}
