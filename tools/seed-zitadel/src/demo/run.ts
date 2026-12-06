// The demo seed's entry (P7, X-U08). `main` in ../index.ts loads this file with a dynamic import only when
// BOS_DEMO_SEED=1, so the production bootstrap never loads it.
import type pg from 'pg';

import type { DevPersona } from '../db-seed.js';
import type { DemoSeedHook } from '../index.js';
import type { DemoSeedContext } from './context.js';

export interface DemoStaffPerson extends DevPersona {
  role: string;
}

/** Throws unless env BOS_DEMO_SEED is exactly '1'. */
export function assertDemoSeedAllowed(_env: NodeJS.ProcessEnv): void {
  throw new Error('not implemented');
}

/** Calls the five lane functions in the order platform, people, finance, supply, commercial. */
export async function runDemoSeed(_ctx: DemoSeedContext): Promise<void> {
  throw new Error('not implemented');
}

/** Inserts the demo staff people's users and memberships, then reads every dev persona's user id. */
export async function demoSeedContext(
  _pool: pg.Pool,
  _staffZitadelOrgId: string,
  _correlationId: string,
  _people: readonly DemoStaffPerson[],
): Promise<DemoSeedContext> {
  throw new Error('not implemented');
}

/** What `main` hands to runSeed when BOS_DEMO_SEED=1. */
export async function demoSeedHook(_connectionString: string): Promise<DemoSeedHook> {
  throw new Error('not implemented');
}
