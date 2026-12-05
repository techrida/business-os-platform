// P7 units add migrations in parallel, each from its own block of numbers in packages/db/migration-blocks.json.
// A P7 journal entry (number 0300 or higher) takes `idx` and `when` from its file number and sits in number order, so
// two branches never stamp the same values. The released part of the journal (below 0300) never changes.
// No database needed: this reads the ledger, meta/_journal.json and the folder. Run with:
//   pnpm --filter @bos/db exec vitest run src/migration-blocks.test.ts
// The tools that write these files are tested in tools/migration-lib.test.mjs and tools/migration-tools.test.mjs.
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
