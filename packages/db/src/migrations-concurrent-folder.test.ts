// The repository's concurrent index folder exists, and every file in it is valid and names an existing migration, so
// its table exists when the lane runs. No database needed:
//   pnpm --filter @bos/db exec vitest run src/migrations-concurrent-folder.test.ts
import { existsSync, readdirSync } from 'node:fs';

import { expect, it } from 'vitest';

import { CONCURRENT_MIGRATIONS_FOLDER, readConcurrentIndexes } from './migrate-concurrent.js';
import { MIGRATIONS_FOLDER } from './migrate.js';

it('every concurrent index file is valid and names an existing migration', () => {
  expect(existsSync(CONCURRENT_MIGRATIONS_FOLDER)).toBe(true);
  const migrations = readdirSync(MIGRATIONS_FOLDER);
  for (const entry of readConcurrentIndexes(CONCURRENT_MIGRATIONS_FOLDER)) {
    expect(
      migrations.some((file) => file.startsWith(`${entry.number}_`)),
      `${entry.file}: no migration ${entry.number}_*.sql`,
    ).toBe(true);
  }
});
