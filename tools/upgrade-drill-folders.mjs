#!/usr/bin/env node
// Builds the migration folders the upgrade drill (infra/backup/upgrade-drill.sh) mounts over the image's migrations.
//
//   node tools/upgrade-drill-folders.mjs --out <dir> [--made-up agree|differ|policy|grant]
//
// Each folder under <dir> is a complete migrations folder (meta/_journal.json plus one .sql per entry):
//   no --made-up         hotfix-first (base + 0240-0299), p7-first (base + 0300 up), full (all)
//   agree | differ       the same three, over all real entries, with a made-up hotfix and a made-up P7 migration
//   policy               policy: all real entries + a made-up tenant-policy migration
//   grant                grant: all real entries + a made-up lookup table
// The made-up migrations are applied only to throwaway databases of the drill. Exit 0 when the folders are written,
// 1 on a refusal, 2 on a usage error.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** @typedef {{ idx: number, version: string, when: number, tag: string, breakpoints: boolean }} JournalEntry */

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const USAGE =
  'usage: node tools/upgrade-drill-folders.mjs --out <dir> [--made-up agree|differ|policy|grant]';
const FLAVOURS = ['agree', 'differ', 'policy', 'grant'];
/** X-P02 journal rule for numbers 0300 and up: `when` = this base + the file number. */
const WHEN_BASE = 1783000001000;

const HOTFIX_TABLE =
  'CREATE TABLE "app"."drill_made_up_hotfix" ("code" text PRIMARY KEY, "note" text NOT NULL);';
const MADE_UP = {
  hotfixAgree: {
    tag: '0299_drill_made_up_hotfix',
    sql: `${HOTFIX_TABLE}
--> statement-breakpoint
INSERT INTO "app"."drill_made_up_hotfix" ("code", "note") VALUES ('fixed', 'same in both orders');
`,
  },
  // Seeds "one row per role", the usual way a hotfix differs between the two orders.
  hotfixDiffer: {
    tag: '0299_drill_made_up_hotfix',
    sql: `${HOTFIX_TABLE}
--> statement-breakpoint
DO $$
BEGIN
	IF to_regclass('app.drill_made_up_roles') IS NOT NULL THEN
		INSERT INTO "app"."drill_made_up_hotfix" ("code", "note")
		SELECT "role_key", 'granted to every role' FROM "app"."drill_made_up_roles";
	END IF;
END
$$;
`,
  },
  p7: {
    tag: '0338_drill_made_up_p7',
    sql: `CREATE TABLE "app"."drill_made_up_roles" ("role_key" text PRIMARY KEY);
--> statement-breakpoint
INSERT INTO "app"."drill_made_up_roles" ("role_key") VALUES ('hr');
`,
  },
  policy: {
    tag: '0339_drill_made_up_tenant_policy',
    sql: `SELECT app.enable_tenant_rls('app.drill_made_up_policy_target');
`,
  },
  lookup: {
    tag: '0337_drill_made_up_lookup',
    sql: `CREATE TABLE "app"."drill_made_up_lookup" ("id" uuid PRIMARY KEY DEFAULT gen_random_uuid());
`,
  },
};

/** @param {string} tag @returns {number} the four digits at the start of the tag */
export function numberOf(tag) {
  if (!/^\d{4}_[a-z0-9_]+$/.test(tag)) throw new Error(`bad migration tag: ${tag}`);
  return Number(tag.slice(0, 4));
}

/** @param {JournalEntry[]} entries @returns {{ base: JournalEntry[], hotfix: JournalEntry[], p7: JournalEntry[] }} */
export function splitEntries(entries) {
  const base = [];
  const hotfix = [];
  const p7 = [];
  for (const entry of entries) {
    const number = numberOf(entry.tag);
    (number < 240 ? base : number < 300 ? hotfix : p7).push(entry);
  }
  return { base, hotfix, p7 };
}

/** @param {JournalEntry[]} entries @param {JournalEntry} extra @returns {JournalEntry[]} a new array with `extra` placed by file number */
export function insertSorted(entries, extra) {
  if (entries.some((entry) => entry.tag === extra.tag)) {
    throw new Error(`tag already in the journal: ${extra.tag}`);
  }
  const number = numberOf(extra.tag);
  const out = [...entries];
  const at = out.findIndex((entry) => numberOf(entry.tag) > number);
  out.splice(at === -1 ? out.length : at, 0, extra);
  return out;
}

/** @param {'agree' | 'differ' | 'policy' | 'grant'} flavour @returns {{ tag: string, sql: string }[]} */
export function madeUpMigrations(flavour) {
  switch (flavour) {
    case 'agree':
      return [MADE_UP.hotfixAgree, MADE_UP.p7];
    case 'differ':
      return [MADE_UP.hotfixDiffer, MADE_UP.p7];
    case 'policy':
      return [MADE_UP.policy];
    case 'grant':
      return [MADE_UP.lookup];
    default:
      throw new Error(`unknown made-up flavour: ${flavour}`);
  }
}

/** The journal entry of a made-up file: X-P02's rule for its number, version and breakpoints of the last real entry. */
function madeUpEntry(tag, last) {
  const number = numberOf(tag);
  return {
    idx: number,
    version: last.version,
    when: WHEN_BASE + number,
    tag,
    breakpoints: last.breakpoints,
  };
}

/** @param {{ source: string, out: string, madeUp?: 'agree' | 'differ' | 'policy' | 'grant' }} input @returns {string[]} the folder names written */
export function writeFolders({ source, out, madeUp }) {
  const journal = JSON.parse(readFileSync(join(source, 'meta', '_journal.json'), 'utf8'));
  /** @type {JournalEntry[]} */
  const real = journal.entries;
  const last = real.at(-1);
  if (last === undefined) throw new Error(`the journal in ${source} has no entries`);
  const made = madeUp === undefined ? [] : madeUpMigrations(madeUp);
  const texts = new Map(made.map((m) => [m.tag, m.sql]));
  const add = (entries, ...tags) =>
    tags.reduce((list, tag) => insertSorted(list, madeUpEntry(tag, last)), entries);

  /** @type {[string, JournalEntry[]][]} */
  let folders;
  if (madeUp === undefined) {
    const { base, hotfix, p7 } = splitEntries(real);
    folders = [
      ['hotfix-first', [...base, ...hotfix]],
      ['p7-first', [...base, ...p7]],
      ['full', real],
    ];
  } else if (madeUp === 'agree' || madeUp === 'differ') {
    const [hotfix, p7] = made.map((m) => m.tag);
    folders = [
      ['hotfix-first', add(real, hotfix)],
      ['p7-first', add(real, p7)],
      ['full', add(real, hotfix, p7)],
    ];
  } else {
    folders = [[madeUp, add(real, made[0].tag)]];
  }

  for (const [name] of folders) {
    if (existsSync(join(out, name))) throw new Error(`${join(out, name)} already exists`);
  }
  for (const [name, entries] of folders) {
    const folder = join(out, name);
    mkdirSync(join(folder, 'meta'), { recursive: true });
    writeFileSync(
      join(folder, 'meta', '_journal.json'),
      `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
    );
    for (const { tag } of entries) {
      const text = texts.get(tag);
      if (text === undefined) copyFileSync(join(source, `${tag}.sql`), join(folder, `${tag}.sql`));
      else writeFileSync(join(folder, `${tag}.sql`), text);
    }
  }
  return folders.map(([name]) => name);
}

function fail(message) {
  console.error(`upgrade-drill-folders: ${message}`);
  process.exit(1);
}

function usage() {
  console.error(USAGE);
  process.exit(2);
}

function main(argv) {
  let out;
  let madeUp;
  for (let i = 0; i < argv.length; i += 1) {
    const value = argv[i + 1];
    if (argv[i] === '--out' && value !== undefined && out === undefined) out = value;
    else if (argv[i] === '--made-up' && FLAVOURS.includes(value) && madeUp === undefined)
      madeUp = value;
    else usage();
    i += 1;
  }
  if (out === undefined) usage();
  let names;
  try {
    names = writeFolders({ source: join(repoRoot, 'packages/db/migrations'), out, madeUp });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  for (const name of names) console.log(`upgrade-drill-folders: wrote ${join(out, name)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2));
}
