// Vitest `globalSetup` for every suite that needs Postgres: starts one postgres:16-alpine container for the
// whole run, prepares it the way infra/postgres/init-dbs.sh does and migrates once into a template database.
// Test files then copy that template with `createTestDatabase()` (test-database.ts).
//
// Wire it in a vitest config: `globalSetup: [fileURLToPath(new URL('<path>/packages/db/src/testing/vitest-global-setup.ts', import.meta.url))]`.
// Needs Docker. The container is stopped when the run ends (Testcontainers' reaper removes it if the run is killed).
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Pool } from 'pg';

import { runMigrations } from '../migrate.js';
import { SYSTEM_ROLE_SELECT_COLUMNS, SYSTEM_ROLE_SELECT_TABLES } from '../system-role.js';

import {
  ENV_PG_URI,
  ENV_TEMPLATE_BASE,
  ENV_TEMPLATE_MIGRATED,
  TEST_APP_BYPASS_PASSWORD,
  TEST_APP_PASSWORD,
  TEST_OWNER_PASSWORD,
  TEST_SYSTEM_PASSWORD,
} from './test-database.js';

const BASE = 'bos_tpl_base';
const MIGRATED = 'bos_tpl_migrated';

function connection(uri: string, user: string, password: string, database: string): string {
  const url = new URL(uri);
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

export default async function setup(): Promise<() => Promise<void>> {
  // Throwaway data: no fsync or full-page writes, enough connections for several workers' pools, and a data
  // directory in memory. Never copy these flags to a real database.
  const container = await new PostgreSqlContainer('postgres:16-alpine')
    .withCommand([
      'postgres',
      '-c',
      'fsync=off',
      '-c',
      'synchronous_commit=off',
      '-c',
      'full_page_writes=off',
      '-c',
      'max_connections=500',
    ])
    .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
    .start();
  try {
    const uri = container.getConnectionUri();
    const admin = new Pool({ connectionString: uri, max: 1 });
    try {
      await admin.query(`CREATE ROLE bos_owner LOGIN PASSWORD '${TEST_OWNER_PASSWORD}'`);
      await admin.query(`CREATE ROLE bos_app LOGIN PASSWORD '${TEST_APP_PASSWORD}'`);
      // Test-only: the app role's rights without row-level security, for integration tests that call services
      // outside a request (section 15 item 2 of the X-T06 spec). Never created outside the test cluster.
      await admin.query(
        `CREATE ROLE bos_app_bypass LOGIN BYPASSRLS PASSWORD '${TEST_APP_BYPASS_PASSWORD}' IN ROLE bos_app`,
      );
      await admin.query(
        `CREATE ROLE bos_system LOGIN BYPASSRLS PASSWORD '${TEST_SYSTEM_PASSWORD}'`,
      );
      await admin.query(`CREATE DATABASE ${BASE} OWNER bos_owner`);
    } finally {
      await admin.end();
    }

    // infra/postgres/init-dbs.sh, minus the zitadel database.
    const baseAdmin = new Pool({ connectionString: connection(uri, 'test', 'test', BASE), max: 1 });
    try {
      await baseAdmin.query('REVOKE ALL ON SCHEMA public FROM PUBLIC');
      await baseAdmin.query('GRANT USAGE ON SCHEMA public TO bos_app');
      await baseAdmin.query(
        'ALTER DEFAULT PRIVILEGES FOR ROLE bos_owner GRANT USAGE ON SCHEMAS TO bos_app',
      );
      await baseAdmin.query(
        'ALTER DEFAULT PRIVILEGES FOR ROLE bos_owner GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bos_app',
      );
      await baseAdmin.query(
        'ALTER DEFAULT PRIVILEGES FOR ROLE bos_owner GRANT USAGE, SELECT ON SEQUENCES TO bos_app',
      );
    } finally {
      await baseAdmin.end();
    }

    const admin2 = new Pool({ connectionString: uri, max: 1 });
    try {
      await admin2.query(`CREATE DATABASE ${MIGRATED} TEMPLATE ${BASE} OWNER bos_owner`);
    } finally {
      await admin2.end();
    }
    await runMigrations(connection(uri, 'bos_owner', TEST_OWNER_PASSWORD, MIGRATED));
    // infra/postgres/provision-system-role.sh, after the first migrate. Grants are copied with the template, so
    // every migrated test database has them; the un-migrated template gets none.
    const migratedAdmin = new Pool({
      connectionString: connection(uri, 'test', 'test', MIGRATED),
      max: 1,
    });
    try {
      await migratedAdmin.query('GRANT USAGE ON SCHEMA app TO bos_system');
      for (const table of SYSTEM_ROLE_SELECT_TABLES) {
        await migratedAdmin.query(`GRANT SELECT ON ${table} TO bos_system`);
      }
      for (const [table, columns] of Object.entries(SYSTEM_ROLE_SELECT_COLUMNS)) {
        await migratedAdmin.query(`GRANT SELECT (${columns.join(', ')}) ON ${table} TO bos_system`);
      }
    } finally {
      await migratedAdmin.end();
    }

    process.env[ENV_PG_URI] = uri;
    process.env[ENV_TEMPLATE_BASE] = BASE;
    process.env[ENV_TEMPLATE_MIGRATED] = MIGRATED;
  } catch (error) {
    await container.stop();
    throw error;
  }
  return async () => {
    await container.stop();
  };
}
