#!/usr/bin/env node
// Checks migration numbers against the block ledger packages/db/migration-blocks.json.
//
//   node tools/check-migration-blocks.mjs                                  every file numbered 0300 or higher is in a unit's block
//   node tools/check-migration-blocks.mjs --unit f03 --base origin/kuu/release-p7
//                                                                          every file added since the base is in that unit's block
//   node tools/check-migration-blocks.mjs --sync --base origin/kuu/release-p7
//                                                                          a merge from main adds only pinned files numbered 0223 to 0299
//   node tools/check-migration-blocks.mjs --branch <name> --base <ref> --head <ref>
//                                                                          CI: the branch name picks the mode
//
// Exit codes: 0 ok, 1 a violation (each printed with its file), 2 wrong usage.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  blockProblems,
  fileProblems,
  modeForBranch,
  parseNameStatus,
  syncProblems,
  unitProblems,
} from './migration-lib.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(repoRoot, 'packages/db/migrations');

const USAGE =
  'usage: node tools/check-migration-blocks.mjs [--unit <unit-id>] [--base <git ref>] [--head <git ref>] [--sync] [--branch <branch name>]';

function git(...args) {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
}

function usage() {
  console.error(USAGE);
  process.exit(2);
}

function violation(message) {
  console.error(`check-migration-blocks: ${message}`);
  process.exit(1);
}

const flags = { sync: false };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === '--sync') flags.sync = true;
  else if (['--unit', '--base', '--head', '--branch'].includes(arg)) {
    if (i + 1 >= argv.length) usage();
    flags[arg.slice(2)] = argv[++i];
  } else usage();
}
// CI passes empty text for these on a push: that counts as "not given".
for (const name of ['base', 'head', 'branch']) if (flags[name] === '') delete flags[name];

const { unit, base, head, branch, sync } = flags;
if (unit !== undefined && sync) usage();
if (branch !== undefined && (unit !== undefined || sync)) usage();
if ((unit !== undefined || sync) && base === undefined) usage();

let mode = { mode: 'all' };
if (sync) mode = { mode: 'sync' };
else if (unit !== undefined) mode = { mode: 'unit', unit: unit.toLowerCase() };
else if (branch !== undefined && base !== undefined) mode = modeForBranch(branch);

let blocks;
try {
  blocks = JSON.parse(readFileSync(join(repoRoot, 'packages/db/migration-blocks.json'), 'utf8'));
} catch {
  violation('cannot read packages/db/migration-blocks.json');
}
const problems = blockProblems(blocks);
if (problems.length === 0) {
  const files = readdirSync(migrationsDir).filter((name) => name.endsWith('.sql'));
  problems.push(...fileProblems(files, blocks));
  if (mode.mode !== 'all') {
    let text;
    try {
      text = git(
        'diff',
        '--name-status',
        '--no-renames',
        `${base}...${head ?? 'HEAD'}`,
        '--',
        'packages/db/migrations',
      );
    } catch (error) {
      violation(`cannot diff (${error.message})`);
    }
    const changes = parseNameStatus(text);
    if (mode.mode === 'unit') {
      problems.push(...unitProblems(changes, blocks, mode.unit));
    } else {
      const manifest = JSON.parse(
        readFileSync(join(repoRoot, 'packages/db/migrations-pinned.json'), 'utf8'),
      );
      problems.push(...syncProblems(changes, manifest));
    }
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`check-migration-blocks: ${problem}`);
  console.error(`check-migration-blocks: ${problems.length} violation(s)`);
  process.exit(1);
}
const label = { all: 'all files', unit: `unit ${mode.unit}`, sync: 'sync' }[mode.mode];
console.log(`check-migration-blocks: ok (${label})`);
