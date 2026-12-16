import { createDb } from '@bos/db';

import { parseFieldKeyring, type CoreConfig } from '../../src/platform/config/config';
import { seedDemoInvoices, seedDemoLeads } from './history';
import { seedDemoConnection, seedDemoWebhook } from './integrations';
import { seedDemoMilestones, seedDemoPurchaseRequests } from './lanes';
import { DemoDataError, assertDemoDatabase, resolveDemoTarget } from './target';

async function main() {
  const url = process.env['BOS_DEMO_DB_URL'];
  if (!url) throw new DemoDataError('Set BOS_DEMO_DB_URL');
  assertDemoDatabase(url, process.env);
  const { keyring, issues } = parseFieldKeyring(
    process.env['FIELD_ENC_KEYS'] ?? '',
    process.env['FIELD_ENC_ACTIVE_KID'],
    process.env['FIELD_ENC_FP_KID'],
  );
  if (!keyring || issues.length > 0) {
    throw new DemoDataError('FIELD_ENC_KEYS is not a valid keyring (use the stack .env values)');
  }
  const config = { FIELD_ENC_KEYS: keyring } as unknown as CoreConfig;
  const handle = createDb(url, { max: 5 });
  const { pool } = handle;
  const lock = await pool.connect();
  try {
    const r = await lock.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('bos-demo-data')) locked`,
    );
    if (!r.rows[0]?.locked) throw new DemoDataError('Another demo data command is running');
    const target = await resolveDemoTarget(pool);
    const parts: [string, () => Promise<number>][] = [
      ['leads', () => seedDemoLeads(pool, target)],
      ['invoices', () => seedDemoInvoices(handle, target)],
      ['purchase requests', () => seedDemoPurchaseRequests(handle, target)],
      ['milestones', () => seedDemoMilestones(handle, target)],
      ['webhook', () => seedDemoWebhook(pool, target, config)],
      ['connection', () => seedDemoConnection(pool, target, config)],
    ];
    for (const [part, run] of parts) {
      const count = await run();
      console.log(`demo data: ${part}: ${count} rows written`);
    }
  } finally {
    await lock.query(`SELECT pg_advisory_unlock(hashtext('bos-demo-data'))`);
    lock.release();
    await handle.close();
  }
}

main().catch((error: unknown) => {
  if (error instanceof DemoDataError) {
    console.error('Demo data command failed:', error.message);
  } else {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    console.error(
      'Demo data command failed:',
      error instanceof Error ? error.name : 'unknown error',
      typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : '',
    );
  }
  process.exitCode = 1;
});
