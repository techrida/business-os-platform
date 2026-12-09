#!/usr/bin/env node
// Writes the migration file of a new tenant table, with the tenant rule already in it (unit X-T01).
//
//   node tools/migration-new.mjs --table <name> --number <NNNN> [--tenant-scoped] [--dry-run]
//
// The file has the tenant columns, the composite keys, the audit attach line and the row-level security line
// `SELECT app.enable_tenant_rls('app.<name>');`. --tenant-scoped leaves out organization_id and its keys.
// --number must lie in a block of packages/db/migration-blocks.json that starts at 0300 or higher and is not a spare
// block (the lead hands those numbers out); the header names the block's owner as the unit. --dry-run prints the
// file and writes nothing. It never overwrites a file.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE =
  'usage: node tools/migration-new.mjs --table <name> --number <NNNN> [--tenant-scoped] [--dry-run]';

function fail(message) {
  console.error(`migration-new: ${message}`);
  process.exit(1);
}

function usage() {
  console.error(USAGE);
  process.exit(2);
}

/** @param {{ table: string, number: string, owner: string, tenantScoped: boolean }} input @returns {string} */
export function renderMigration(input) {
  const { table, number, owner, tenantScoped } = input;
  const lines = [
    `-- ${number}_${table}: say here what this table stores (unit ${owner.toUpperCase()}).`,
    '',
    "SET LOCAL lock_timeout = '5s';",
    '--> statement-breakpoint',
    `CREATE TABLE "app"."${table}" (`,
    '\t"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,',
    '\t"tenant_id" uuid NOT NULL,',
    ...(tenantScoped ? [] : ['\t"organization_id" uuid NOT NULL,']),
    "\t-- add the table's own columns and constraints here",
    `\tCONSTRAINT "${table}_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "app"."tenants"("id"),`,
    ...(tenantScoped
      ? [`\tCONSTRAINT "${table}_tenant_id_unique" UNIQUE("tenant_id", "id")`]
      : [
          `\tCONSTRAINT "${table}_tenant_org_fk" FOREIGN KEY ("tenant_id", "organization_id") REFERENCES "app"."organizations"("tenant_id", "id"),`,
          `\tCONSTRAINT "${table}_tenant_id_unique" UNIQUE("tenant_id", "id"),`,
          `\tCONSTRAINT "${table}_tenant_org_id_unique" UNIQUE("tenant_id", "organization_id", "id")`,
        ]),
    ');',
    '--> statement-breakpoint',
    `SELECT audit.attach('app.${table}');`,
    '--> statement-breakpoint',
    `SELECT app.enable_tenant_rls('app.${table}');`,
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * Creates `path` with `text` only if no file is there, even one written after an earlier check by another session.
 * @param {string} path @param {string} text @returns {boolean} false when the file already exists
 */
export function writeExclusive(path, text) {
  try {
    writeFileSync(path, text, { flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

function parseArgs(argv) {
  const parsed = {
    table: undefined,
    number: undefined,
    tenantScoped: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--tenant-scoped') parsed.tenantScoped = true;
    else if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--table' || arg === '--number') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) usage();
      parsed[arg.slice(2)] = value;
      i += 1;
    } else usage();
  }
  if (parsed.table === undefined || parsed.number === undefined) usage();
  return parsed;
}

function main() {
  const { table, number, tenantScoped, dryRun } = parseArgs(process.argv.slice(2));
  const file = `${number}_${table}.sql`;
  if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(file))
    fail(`${file} must be named <NNNN>_<snake_case_name>.sql`);

  const value = Number(number);
  let entry;
  try {
    const blocks = JSON.parse(
      readFileSync(join(repoRoot, 'packages/db/migration-blocks.json'), 'utf8'),
    );
    entry = blocks.find((block) => block.from >= 300 && block.from <= value && value <= block.to);
  } catch {
    entry = undefined;
  }
  if (entry === undefined) fail(`number ${number} is outside every P7 migration block`);
  if (entry.owner.endsWith('-spare'))
    fail(`number ${number} is in a spare block; ask the lead for one`);

  const relative = `packages/db/migrations/${file}`;
  const path = join(repoRoot, relative);
  if (existsSync(path)) fail(`${file} already exists`);

  const text = renderMigration({
    table,
    number,
    owner: entry.owner,
    tenantScoped,
  });
  if (dryRun) {
    console.log(`migration-new: would write ${relative}`);
    process.stdout.write(text);
    return;
  }
  if (!writeExclusive(path, text)) fail(`${file} already exists`);
  console.log(`migration-new: wrote ${relative}`);
  console.log(`next: node tools/migration-append.mjs ${relative}`);
  console.log('then: node tools/pin-migrations.mjs');
  if (tenantScoped) {
    console.log(
      `also: ask the lead to add 'app.${table}' to TENANT_SCOPED in packages/db/src/check-tenancy.ts`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
