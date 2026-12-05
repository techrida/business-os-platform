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
  return Number.parseInt(name.slice(0, 4), 10);
}

/** @param {number} number @returns {string} four digits: 37 -> '0037' */
export function pad(number) {
  return String(number).padStart(4, '0');
}

/** @param {unknown} blocks @returns {string[]} empty when the ledger is valid */
export function blockProblems(blocks) {
  if (!Array.isArray(blocks) || blocks.length === 0)
    return ['migration-blocks.json must be a non-empty array'];
  const problems = [];
  blocks.forEach((row, i) => {
    const valid =
      typeof row === 'object' &&
      row !== null &&
      Number.isInteger(row.from) &&
      Number.isInteger(row.to) &&
      row.from <= row.to &&
      typeof row.owner === 'string' &&
      /^[a-z0-9-]+$/.test(row.owner);
    if (!valid) {
      problems.push(
        `row ${i}: must be { "from": integer, "to": integer, "owner": lower-case text } with from <= to`,
      );
      return;
    }
    if (i === 0) {
      if (row.from !== 240 || row.to !== 299 || row.owner !== MAIN_OWNER)
        problems.push('row 0 must be { "from": 240, "to": 299, "owner": "main" }');
      return;
    }
    if (row.from < P7_FIRST_NUMBER)
      problems.push(`row ${i} (${row.owner}): a block other than main starts at 0300 or higher`);
    const before = blocks[i - 1];
    if (row.from <= before.to)
      problems.push(
        `row ${i} (${row.owner}) starts at ${pad(row.from)}, not after the row before it (${before.owner}, to ${pad(before.to)})`,
      );
  });
  return problems;
}

/** @param {Block[]} blocks @param {number} number @returns {Block | undefined} */
export function blockOf(blocks, number) {
  return blocks.find((row) => row.from <= number && number <= row.to);
}

/** The block message for `name`, or undefined when its number is in a unit's block (or main's). */
function numberError(name, number, block) {
  if (block === undefined)
    return `${name}: number ${pad(number)} is outside every block of packages/db/migration-blocks.json`;
  if (block.owner.endsWith(SPARE_SUFFIX))
    return `${name}: number ${pad(number)} is in the spare block "${block.owner}"; ask the lead for a block`;
  return undefined;
}

/** The entry of a file numbered 0300 or higher: its values come from the number alone. */
function p7Entry(journal, number, tag) {
  return { idx: number, version: journal.version ?? '7', when: P7_WHEN_BASE + number, tag, breakpoints: true };
}

/** True when the journal is NOT in order: a released entry after a P7 one, a P7 entry not stamped from its number, or P7 numbers not rising. */
function orderProblem(entries) {
  let seenP7 = false;
  let lastNumber = -1;
  for (const entry of entries) {
    const number = numberOf(entry.tag);
    if (number < P7_FIRST_NUMBER) {
      if (seenP7) return true;
      continue;
    }
    seenP7 = true;
    if (entry.idx !== number || entry.when !== P7_WHEN_BASE + number) return true;
    if (number <= lastNumber) return true;
    lastNumber = number;
  }
  return false;
}

/** @param {Journal} journal @returns {string} */
export function formatJournal(journal) {
  return `${JSON.stringify(journal, null, 2)}\n`;
}

/** Adds the entry of `tag` to `journal.entries` in its place and returns it. @param {Journal} journal @param {string} tag @param {Block[]} blocks @returns {JournalEntry} */
export function insertEntry(journal, tag, blocks) {
  const number = numberOf(tag);
  // The tag check comes first: an entry that exists is the plainer answer, also for a released tag in no block.
  if (journal.entries.some((entry) => entry.tag === tag)) throw new Error(`${tag} is already in the journal`);
  const block = blockOf(blocks, number);
  const blockError = numberError(tag, number, block);
  if (blockError !== undefined) throw new Error(blockError);
  if (orderProblem(journal.entries))
    throw new Error(
      'the journal is out of order from 0300 on; run node tools/migration-append.mjs --rebuild',
    );
  const released = journal.entries.filter((entry) => numberOf(entry.tag) < P7_FIRST_NUMBER);
  if (block?.owner === MAIN_OWNER) {
    // A correction on the released line (main's block): what main's tool gives, counted over the released part.
    const last = released.at(-1);
    const entry = {
      idx: released.reduce((max, e) => Math.max(max, e.idx), -1) + 1,
      version: last?.version ?? journal.version ?? '7',
      when: released.reduce((max, e) => Math.max(max, e.when), 0) + 1,
      tag,
      breakpoints: last?.breakpoints ?? true,
    };
    journal.entries.splice(released.length, 0, entry);
    return entry;
  }
  const taken = journal.entries.find(
    (entry) => numberOf(entry.tag) >= P7_FIRST_NUMBER && numberOf(entry.tag) === number,
  );
  if (taken !== undefined) throw new Error(`${tag}: number ${pad(number)} is already used by ${taken.tag}`);
  const entry = p7Entry(journal, number, tag);
  const at = journal.entries.findIndex(
    (e) => numberOf(e.tag) >= P7_FIRST_NUMBER && numberOf(e.tag) > number,
  );
  journal.entries.splice(at === -1 ? journal.entries.length : at, 0, entry);
  return entry;
}

/** @param {Journal} journal @param {string[]} files @param {Block[]} blocks @returns {Journal} */
export function rebuildJournal(journal, files, blocks) {
  const released = journal.entries.filter((entry) => numberOf(entry.tag) < P7_FIRST_NUMBER);
  const sorted = [...files].sort();
  const badName = sorted.find((file) => !MIGRATION_FILE_NAME.test(file));
  if (badName !== undefined) throw new Error(`${badName} must be named <NNNN>_<snake_case_name>.sql`);
  const releasedTags = new Set(released.map((entry) => entry.tag));
  const tagOf = (file) => file.slice(0, -'.sql'.length);
  for (const file of sorted) {
    if (numberOf(file) < P7_FIRST_NUMBER && !releasedTags.has(tagOf(file)))
      throw new Error(
        `${file} has no journal entry; --rebuild never writes an entry below 0300, take main's journal first`,
      );
  }
  const fileTags = new Set(sorted.map(tagOf));
  const orphan = released.find((entry) => !fileTags.has(entry.tag));
  if (orphan !== undefined)
    throw new Error(
      `${orphan.tag} is in the journal but has no file; --rebuild never removes an entry below 0300`,
    );
  const p7Files = sorted
    .filter((file) => numberOf(file) >= P7_FIRST_NUMBER)
    .sort((a, b) => numberOf(a) - numberOf(b));
  p7Files.forEach((file, i) => {
    const number = numberOf(file);
    const blockError = numberError(file, number, blockOf(blocks, number));
    if (blockError !== undefined) throw new Error(blockError);
    const before = p7Files[i - 1];
    if (before !== undefined && numberOf(before) === number)
      throw new Error(`${file}: number ${pad(number)} is also used by ${before}`);
  });
  const p7Entries = p7Files.map((file) => p7Entry(journal, numberOf(file), tagOf(file)));
  return { ...journal, entries: [...released, ...p7Entries] };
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
