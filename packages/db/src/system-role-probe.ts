// Proves the bos_system role on the connection the app will use for cross-tenant reads.
//
//   node packages/db/dist/system-role-probe.js     (pnpm --filter @bos/db run probe-system-role)
//
// Reads DATABASE_SYSTEM_URL (the bos_system connection) and DATABASE_MIGRATE_URL (the owner, which creates and drops
// the probe table). Exit code 0 and `probe-system-role: ok` when every check passes; exit code 1 and one line per
// failure otherwise.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { probeSystemRole } from './system-role.js';

async function main(): Promise<void> {
  const systemUrl = process.env['DATABASE_SYSTEM_URL'];
  const ownerUrl = process.env['DATABASE_MIGRATE_URL'];
  for (const [name, value] of [
    ['DATABASE_SYSTEM_URL', systemUrl],
    ['DATABASE_MIGRATE_URL', ownerUrl],
  ] as const) {
    if (!value) {
      console.error(`probe-system-role: ${name} is not set`);
      process.exitCode = 1;
      return;
    }
  }
  try {
    const result = await probeSystemRole(systemUrl!, ownerUrl!);
    if (!result.ok) {
      // Check names and fixed details only: nothing from a connection string can leak into a log.
      for (const failure of result.failures) {
        console.error(`probe-system-role: FAIL ${failure.check}: ${failure.detail}`);
      }
      process.exitCode = 1;
    } else {
      console.log('probe-system-role: ok');
    }
  } catch (error) {
    // Message only: a pg error can echo connection details.
    console.error(
      `probe-system-role: could not run (${error instanceof Error ? error.message : 'unknown error'})`,
    );
    process.exitCode = 1;
  }
}

/** True when this file is the program being run (node system-role-probe.js), false when it is imported. */
function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void main();
}
