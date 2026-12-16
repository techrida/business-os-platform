import type { DbHandle } from '@bos/db';

import type { DemoTarget, Pool } from './target';

export const HISTORY_MONTHS = 6;

/** Item n of total, spread evenly over the HISTORY_MONTHS * 30 days before anchor, oldest first; never after anchor. */
export function historyDate(_anchor: Date, _n: number, _total: number): Date {
  throw new Error('not implemented');
}

export async function seedDemoLeads(_pool: Pool, _target: DemoTarget): Promise<number> {
  throw new Error('not implemented');
}

export async function seedDemoInvoices(_handle: DbHandle, _target: DemoTarget): Promise<number> {
  throw new Error('not implemented');
}
