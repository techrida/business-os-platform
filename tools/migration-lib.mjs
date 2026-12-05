// Rules for migration numbers, the journal and the pin manifest, shared by tools/migration-append.mjs,
// tools/pin-migrations.mjs and tools/check-migration-blocks.mjs. No dependency outside Node.
//
// Each P7 unit owns a block of numbers in packages/db/migration-blocks.json. A journal entry numbered 0300 or higher
// takes `idx` = its number and `when` = P7_WHEN_BASE + its number and sits in number order after every released
// entry (below 0300). Released entries are never rewritten. Tests: tools/migration-lib.test.mjs.

/** @typedef {{ from: number, to: number, owner: string }} Block */
/** @typedef {{ idx: number, version: string, when: number, tag: string, breakpoints: boolean }} JournalEntry */
/** @typedef {{ version?: string, dialect?: string, entries: JournalEntry[] }} Journal */
/** @typedef {{ status: string, file: string }} Change   status: first letter of a `git diff --name-status` line; file: the file name without its folder */
/** @typedef {{ mode: 'all' } | { mode: 'sync' } | { mode: 'unit', unit: string }} BlockCheckMode */

export const P7_FIRST_NUMBER = 300;
export const P7_WHEN_BASE = 1783000001000;
export const MAIN_OWNER = 'main';
export const SPARE_SUFFIX = '-spare';
export const MIGRATION_FILE_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;
export const UNIT_BRANCH = /^kuu\/p7-((?:x-)?[a-z]\d{2})(?:-|$)/;
export const SYNC_BRANCH_PREFIX = 'kuu/sync-main-';

/** @param {string} name @returns {number} */
export function numberOf(name) {
  throw new Error('not implemented');
}

/** @param {number} number @returns {string} four digits: 37 -> '0037' */
export function pad(number) {
  throw new Error('not implemented');
}

/** @param {unknown} blocks @returns {string[]} empty when the ledger is valid */
export function blockProblems(blocks) {
  throw new Error('not implemented');
}

/** @param {Block[]} blocks @param {number} number @returns {Block | undefined} */
export function blockOf(blocks, number) {
  throw new Error('not implemented');
}

/** @param {Journal} journal @returns {string} */
export function formatJournal(journal) {
  throw new Error('not implemented');
}

/** Adds the entry of `tag` to `journal.entries` in its place and returns it. @param {Journal} journal @param {string} tag @param {Block[]} blocks @returns {JournalEntry} */
export function insertEntry(journal, tag, blocks) {
  throw new Error('not implemented');
}

/** @param {Journal} journal @param {string[]} files @param {Block[]} blocks @returns {Journal} */
export function rebuildJournal(journal, files, blocks) {
  throw new Error('not implemented');
}

/** @param {Record<string, string>} manifest @param {Record<string, string>} hashes @returns {{ unpinned: string[], changed: string[], missing: string[] }} */
export function pinProblems(manifest, hashes) {
  throw new Error('not implemented');
}

/** @param {string | undefined} branch @returns {BlockCheckMode} */
export function modeForBranch(branch) {
  throw new Error('not implemented');
}

/** @param {string} text output of `git diff --name-status` @returns {Change[]} */
export function parseNameStatus(text) {
  throw new Error('not implemented');
}

/** @param {string[]} files @param {Block[]} blocks @returns {string[]} */
export function fileProblems(files, blocks) {
  throw new Error('not implemented');
}

/** @param {Change[]} changes @param {Block[]} blocks @param {string} unit @returns {string[]} */
export function unitProblems(changes, blocks, unit) {
  throw new Error('not implemented');
}

/** @param {Change[]} changes @param {Record<string, string>} manifest @returns {string[]} */
export function syncProblems(changes, manifest) {
  throw new Error('not implemented');
}
