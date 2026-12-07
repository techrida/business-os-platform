import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const eslint = fileURLToPath(new URL('../node_modules/eslint/bin/eslint.js', import.meta.url));

// Keep ESLint's root-relative config and discovery rules. The final pass
// scans everything not already covered, including new top-level directories.
// Each process releases its TypeScript project graphs before the next starts.
export const LINT_PARTITIONS = [
  { name: 'api', paths: ['apps/api'] },
  { name: 'workspace', paths: ['apps/workspace'] },
  {
    name: 'remaining',
    paths: ['.', '--ignore-pattern', 'apps/api/**', '--ignore-pattern', 'apps/workspace/**'],
  },
];

export function lintArguments(partition) {
  return ['--max-old-space-size=10240', eslint, ...partition.paths, '--max-warnings', '0'];
}

function lintAll() {
  let failed = false;
  for (const partition of LINT_PARTITIONS) {
    console.log(`\nLint: ${partition.name}`);
    const result = spawnSync(process.execPath, lintArguments(partition), { stdio: 'inherit' });
    if (result.error) console.error(result.error);
    if (result.signal) console.error(`ESLint stopped by ${result.signal}`);
    if (result.status !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = lintAll();
}
