// P7 units add migrations in parallel, each from its own block of numbers in packages/db/migration-blocks.json.
// A P7 journal entry (number 0300 or higher) takes `idx` and `when` from its file number and sits in number order, so
// two branches never stamp the same values. The released part of the journal (below 0300) never changes.
// No database needed: this reads the ledger, meta/_journal.json and the folder. Run with:
//   pnpm --filter @bos/db exec vitest run src/migration-blocks.test.ts
// The tools that write these files are tested in tools/migration-lib.test.mjs and tools/migration-tools.test.mjs.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MIGRATIONS_FOLDER } from './migrate.js';

interface Block {
  from: number;
  to: number;
  owner: string;
}

const blocks = JSON.parse(
  readFileSync(join(MIGRATIONS_FOLDER, '..', 'migration-blocks.json'), 'utf8'),
) as Block[];

interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
}

const raw = readFileSync(join(MIGRATIONS_FOLDER, 'meta/_journal.json'), 'utf8');
const entries = (JSON.parse(raw) as { entries: JournalEntry[] }).entries;
const files = readdirSync(MIGRATIONS_FOLDER).filter((name) => name.endsWith('.sql'));
const numberOf = (name: string) => Number.parseInt(name.slice(0, 4), 10);

describe('packages/db/migration-blocks.json', () => {
  it('lists blocks in rising order with no overlap', () => {
    expect(blocks[0]).toEqual({ from: 240, to: 299, owner: 'main' });
    for (const block of blocks) {
      expect(Number.isInteger(block.from) && Number.isInteger(block.to)).toBe(true);
      expect(block.from).toBeLessThanOrEqual(block.to);
      expect(block.owner).toMatch(/^[a-z0-9-]+$/);
    }
    blocks.slice(1).forEach((block, i) => {
      expect(block.from).toBeGreaterThanOrEqual(300);
      expect(block.from).toBeGreaterThan(blocks[i]?.to ?? Infinity);
    });
  });

  it("holds every migration file numbered 0300 or higher in a unit's block", () => {
    const p7Files = files.filter((name) => numberOf(name) >= 300);
    const outside = p7Files.filter((name) => {
      const number = numberOf(name);
      const block = blocks.find((row) => row.from <= number && number <= row.to);
      return block === undefined || block.owner.endsWith('-spare');
    });
    expect(outside).toEqual([]);
    const numbers = p7Files.map(numberOf);
    expect(numbers.filter((number, i) => numbers.indexOf(number) !== i)).toEqual([]);
  });
});

/** The journal text up to the end of the 0239 entry, as merged from `main` 0d4a04794 (2026-12-05). */
const RELEASED_JOURNAL_SHA256 = '9a29a413a05b54a758b63b606f5832772cc77dfeebfcbbc52487d5b63363c3d9';
const P7_WHEN_BASE = 1783000001000;

describe('the journal from 0300 on', () => {
  it('stamps every entry numbered 0300 or higher from its number', () => {
    const wrong = entries
      .filter((entry) => numberOf(entry.tag) >= 300)
      .filter((entry) => {
        const number = numberOf(entry.tag);
        return entry.idx !== number || entry.when !== P7_WHEN_BASE + number;
      })
      .map((entry) => entry.tag);
    expect(wrong).toEqual([]);
  });

  it('keeps released entries first and later entries in number order', () => {
    const firstP7 = entries.findIndex((entry) => numberOf(entry.tag) >= 300);
    const releasedAfterP7 =
      firstP7 === -1
        ? []
        : entries
            .slice(firstP7)
            .filter((entry) => numberOf(entry.tag) < 300)
            .map((entry) => entry.tag);
    expect(releasedAfterP7).toEqual([]);
    const numbers = entries.map((entry) => numberOf(entry.tag)).filter((number) => number >= 300);
    expect(numbers.filter((number, i) => i > 0 && number <= (numbers[i - 1] ?? 0))).toEqual([]);
  });

  it('keeps the released journal up to 0239 byte for byte', () => {
    const END = '"tag": "0239_portal_avatar_permission",\n      "breakpoints": true\n    }';
    expect(raw.indexOf(END)).not.toBe(-1);
    const cut = raw.indexOf(END) + END.length;
    expect(cut).toBe(20636);
    expect(createHash('sha256').update(raw.slice(0, cut)).digest('hex')).toBe(
      RELEASED_JOURNAL_SHA256,
    );
  });
});
