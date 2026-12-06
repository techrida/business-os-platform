#!/usr/bin/env node
// Builds the migration folders the upgrade drill (infra/backup/upgrade-drill.sh) mounts over the image's migrations.
//
//   node tools/upgrade-drill-folders.mjs --out <dir> [--made-up agree|differ|policy|grant]
//
// Exit 0 when the folders are written, 1 on a refusal, 2 on a usage error.
import { pathToFileURL } from 'node:url';

/** @typedef {{ idx: number, version: string, when: number, tag: string, breakpoints: boolean }} JournalEntry */

/** @param {string} tag @returns {number} the four digits at the start of the tag */
export function numberOf(tag) {
  throw new Error('not implemented');
}

/** @param {JournalEntry[]} entries @returns {{ base: JournalEntry[], hotfix: JournalEntry[], p7: JournalEntry[] }} */
export function splitEntries(entries) {
  throw new Error('not implemented');
}

/** @param {JournalEntry[]} entries @param {JournalEntry} extra @returns {JournalEntry[]} a new array with `extra` placed by file number */
export function insertSorted(entries, extra) {
  throw new Error('not implemented');
}

/** @param {'agree' | 'differ' | 'policy' | 'grant'} flavour @returns {{ tag: string, sql: string }[]} */
export function madeUpMigrations(flavour) {
  throw new Error('not implemented');
}

/** @param {{ source: string, out: string, madeUp?: 'agree' | 'differ' | 'policy' | 'grant' }} input @returns {string[]} the folder names written */
export function writeFolders(input) {
  throw new Error('not implemented');
}

function main() {
  throw new Error('not implemented');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
