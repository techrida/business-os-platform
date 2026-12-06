// The chart library is the only new dependency, and it loads lazily (unit C03): only chart-client imports it, and no
// file imports chart-client statically, so no page carries the library in its first bundle.
import { globSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', '..');
const files = globSync('**/*.{ts,tsx}', { cwd: SRC }).map((f) => ({
  path: `src/${f.split(sep).join('/')}`,
  text: readFileSync(join(SRC, f), 'utf8'),
}));

describe('chart library', () => {
  it('only chart-client imports the chart library, and only lazily', () => {
    const self = relative(join(SRC, '..'), __filename).split(sep).join('/');
    const others = files.filter((f) => f.path !== self);
    expect(others.filter((f) => f.text.includes("from 'recharts'")).map((f) => f.path)).toEqual([
      'src/components/charts/chart-client.tsx',
    ]);
    const staticImport =
      /import\s[^;]*?from\s+'(?:\.\/chart-client|@\/components\/charts\/chart-client)'/;
    expect(others.filter((f) => staticImport.test(f.text)).map((f) => f.path)).toEqual([]);
    expect(files.find((f) => f.path === 'src/components/charts/bar-chart.tsx')?.text).toContain(
      "import('./chart-client')",
    );
    const pkg = JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies).toHaveProperty('recharts');
  });
});
