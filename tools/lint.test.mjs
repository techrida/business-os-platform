import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { lintArguments, LINT_PARTITIONS } from './lint.mjs';

const runner = fileURLToPath(new URL('./lint.mjs', import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'bos-lint-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (name, body = 'export const x = 1;\n') => {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  };
  write(
    'eslint.config.mjs',
    `export default [
      { ignores: ['**/dist/**', '**/.dev/**'] },
      { files: ['**/*.{ts,tsx,js,jsx,mjs,cjs}'], rules: { 'no-unused-vars': 'warn' } },
    ];`,
  );
  write('root.js');
  write('apps/api/src/main.ts');
  write('apps/workspace/src/page.tsx');
  write('apps/portal/src/page.jsx');
  write('packages/example/src/index.mjs');
  write('.github/qa/check.cjs', 'module.exports = { x: 1 };\n');
  write('new-directory/index.js');
  write('apps/api/dist/ignored.js');
  write('apps/workspace/.dev/ignored.js');
  write('node_modules/ignored/index.js');
  return { cwd, write };
}

function pathsOf(cwd, args) {
  const result = spawnSync(process.execPath, [...args, '--format', 'json'], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout).map(({ filePath }) => relative(cwd, filePath));
}

test('partitions discover exactly the old root invocation, once each', (t) => {
  const { cwd } = fixture(t);
  const baseline = pathsOf(cwd, lintArguments({ paths: ['.'] })).sort();
  const partitioned = LINT_PARTITIONS.flatMap((part) => pathsOf(cwd, lintArguments(part))).sort();
  assert.deepEqual(partitioned, baseline);
  assert.equal(new Set(partitioned).size, partitioned.length);
  assert.ok(partitioned.includes(join('new-directory', 'index.js')));
  assert.ok(partitioned.includes(join('.github', 'qa', 'check.cjs')));
  assert.ok(partitioned.every((file) => !file.includes('ignored')));
});

test('a warning in any partition fails the root command', (t) => {
  const { cwd, write } = fixture(t);
  write('apps/api/src/warn.ts', 'const unused = 1;');
  const result = spawnSync(process.execPath, [runner], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /no-unused-vars/);
  assert.match(result.stdout, /Lint: remaining/);
});

test('an unmatched required partition is an error, not silently skipped', (t) => {
  const { cwd } = fixture(t);
  rmSync(join(cwd, 'apps', 'api'), { recursive: true });
  const result = spawnSync(process.execPath, [runner], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No files matching the pattern/);
});
