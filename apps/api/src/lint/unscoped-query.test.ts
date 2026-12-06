// Proves the root eslint.config.mjs runs both unscoped-query rules (security#7) on API code, and only there.
// It lints text as if it lived at a real path, so no fixture file sits in the tree to trip `eslint .`.
// `filePath` must be an existing file because typed linting looks the path up in the tsconfig program.
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

// The first typed lint builds the TypeScript program for the whole repo, which can take 20 s or more.
vi.setConfig({ testTimeout: 120_000 });

let eslint: ESLint;

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${repoRoot}${filePath}` });
  // A parse or config error has no ruleId; without this, an empty list would pass for the wrong reason.
  expect((result?.messages ?? []).filter((m) => m.ruleId === null)).toEqual([]);
  return (result?.messages ?? [])
    .map((m) => m.ruleId)
    .filter((id): id is string => id?.startsWith('bos/') ?? false);
}

const SAMPLE =
  "import { users } from '@bos/db';\n" +
  'export class Sample {\n' +
  '  constructor(private readonly db: { select: () => { from: (t: unknown) => unknown } }) {}\n' +
  '  list(): unknown {\n' +
  '    return this.db.select().from(users);\n' +
  '  }\n' +
  '}\n';

beforeAll(() => {
  // Discovers the root eslint.config.mjs, the same file `pnpm lint` uses.
  eslint = new ESLint({ cwd: repoRoot });
});

describe('unscoped-query rules in the root config', () => {
  it('the root config fails a bare statement and a query with no tenant in API code', async () => {
    const found = await ruleIds(SAMPLE, 'apps/api/src/app.module.ts');
    expect(found.sort()).toEqual(['bos/no-bare-pool-statement', 'bos/no-unscoped-query']);
  });

  it('test files are left out', async () => {
    expect(await ruleIds(SAMPLE, 'apps/api/src/app.setup.test.ts')).toEqual([]);
  });

  it('the rules do not run outside apps/api/src', async () => {
    expect(await ruleIds(SAMPLE, 'packages/db/src/scoped.ts')).toEqual([]);
  });
});
