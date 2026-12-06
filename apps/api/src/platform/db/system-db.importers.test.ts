// Proves the SYSTEM_DB allowlist (X-T03): the read-only pool that skips row-level security is imported only by the
// files SYSTEM_DB_IMPORTERS names in eslint.config.mjs, and the lint rule refuses it anywhere else while the
// raw-driver rule still applies to the same files.
import { readFileSync, readdirSync } from 'node:fs';
import { join, matchesGlob, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { describe, expect, it, vi } from 'vitest';

// @ts-expect-error eslint.config.mjs is plain JavaScript with no type declarations.
import { SYSTEM_DB_IMPORTERS } from '../../../../../eslint.config.mjs';

const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
const OUTSIDER = 'apps/api/src/app.module.ts';

// The first typed lint builds the TypeScript program for the whole repo, which can take 20 s or more.
vi.setConfig({ testTimeout: 120_000 });

function appSourceFiles(): string[] {
  const dir = join(repoRoot, 'apps/api/src');
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts') && !/\.(test|spec)\.ts$/.test(name))
    .map((name) => relative(repoRoot, join(dir, name)).split('\\').join('/'));
}

describe('SYSTEM_DB importers', () => {
  it('only the listed files import SYSTEM_DB', async () => {
    const allowlist = SYSTEM_DB_IMPORTERS as string[];
    const importers = appSourceFiles().filter(
      (file) =>
        !file.endsWith('platform/db/system-db.ts') &&
        readFileSync(join(repoRoot, file), 'utf8').includes("system-db'"),
    );
    const listed = (file: string) => allowlist.some((pattern) => matchesGlob(file, pattern));
    expect(importers.filter((file) => !listed(file))).toEqual([]);
    // Every file named outright (not a folder glob) still imports it: a stale entry widens the list for nothing.
    expect(allowlist.filter((pattern) => !pattern.includes('*')).sort()).toEqual(
      importers.filter((file) => !file.startsWith('apps/api/src/platform/db/')).sort(),
    );

    const eslint = new ESLint({ cwd: repoRoot });
    const messages = async (code: string) =>
      ((await eslint.lintText(code, { filePath: `${repoRoot}${OUTSIDER}` }))[0]?.messages ?? [])
        .filter((m) => m.ruleId === 'no-restricted-imports')
        .map((m) => m.message)
        .join(' ');
    expect(
      await messages(
        "import { SYSTEM_DB } from './platform/db/system-db';\nexport const x = SYSTEM_DB;\n",
      ),
    ).toContain('SYSTEM_DB_IMPORTERS');
    // The second no-restricted-imports block replaces the first for these files: the driver rule must still fire.
    expect(await messages("import { Pool } from 'pg';\nexport const p = Pool;\n")).toContain(
      '@bos/db',
    );
  });
});
