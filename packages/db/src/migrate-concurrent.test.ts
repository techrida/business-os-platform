// Concurrent index files are read and checked before anything runs. No database needed:
//   pnpm --filter @bos/db exec vitest run src/migrate-concurrent.test.ts
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import {
  CONCURRENT_MIGRATIONS_FOLDER,
  concurrentFolderFor,
  readConcurrentIndexes,
} from './migrate-concurrent.js';
import { MIGRATIONS_FOLDER } from './migrate.js';

const folders: string[] = [];

/** A temporary lane folder holding the given files. */
async function laneFolder(files: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'bos-concurrent-'));
  folders.push(folder);
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
  return folder;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((f) => rm(f, { recursive: true, force: true })));
});

it('reads a valid index file and drops its comment lines', async () => {
  const folder = await laneFolder({
    '0005_lane_probe_v_idx.sql':
      '-- Speeds up the probe list.\nCREATE INDEX CONCURRENTLY IF NOT EXISTS lane_probe_v_idx\n  ON public.lane_probe (v);\n',
    '.gitkeep': '',
  });
  expect(readConcurrentIndexes(folder)).toEqual([
    {
      file: '0005_lane_probe_v_idx.sql',
      number: '0005',
      name: 'lane_probe_v_idx',
      schema: 'public',
      table: 'lane_probe',
      sql: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS lane_probe_v_idx\n  ON public.lane_probe (v);',
    },
  ]);
});

it.each([
  [
    'a name without four digits',
    '5_x.sql',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS x ON public.t (a);',
    'the name must be',
  ],
  ['a plain index', '0005_x.sql', 'CREATE INDEX x ON public.t (a);', 'exactly one'],
  [
    'a unique index',
    '0005_x.sql',
    'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS x ON public.t (a);',
    'exactly one',
  ],
  [
    'two statements',
    '0005_x.sql',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS x ON public.t (a); DROP TABLE public.t;',
    'exactly one',
  ],
  [
    'an index named unlike the file',
    '0005_x.sql',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS y ON public.t (a);',
    'the index is named y',
  ],
  [
    'an unqualified table',
    '0005_x.sql',
    'CREATE INDEX CONCURRENTLY IF NOT EXISTS x ON t (a);',
    'exactly one',
  ],
])('refuses a bad index file: %s', async (_case, file, text, message) => {
  const folder = await laneFolder({ [file]: text });
  expect(() => readConcurrentIndexes(folder)).toThrow(message);
});

it('a missing folder gives no files, and only the real main folder picks up the real lane', () => {
  expect(readConcurrentIndexes('/nonexistent/bos-concurrent')).toEqual([]);
  expect(concurrentFolderFor(MIGRATIONS_FOLDER, undefined)).toBe(CONCURRENT_MIGRATIONS_FOLDER);
  expect(concurrentFolderFor('/tmp/x', undefined)).toBeNull();
  expect(concurrentFolderFor('/tmp/x', '/tmp/y')).toBe('/tmp/y');
  expect(concurrentFolderFor(MIGRATIONS_FOLDER, null)).toBeNull();
});
