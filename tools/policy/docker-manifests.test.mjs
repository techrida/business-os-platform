// Policy test: a Dockerfile that installs the pnpm workspace with --frozen-lockfile from copied manifests must copy
// every workspace package.json, or pnpm refuses the lockfile (ERR_PNPM_OUTDATED_LOCKFILE) once a new package lands.
// Run: node --test tools/policy/docker-manifests.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);

/** The `packages:` globs of pnpm-workspace.yaml; each is `<dir>/*`. */
function workspaceManifests() {
  const yaml = readFileSync(new URL('pnpm-workspace.yaml', root), 'utf8');
  const block = /^packages:\n((?:\s+-\s+\S+\n)+)/m.exec(yaml);
  assert.ok(block, 'pnpm-workspace.yaml has a packages: list');
  const globs = [...block[1].matchAll(/-\s+(\S+)/g)].map((m) => m[1]);
  return globs.flatMap((glob) => {
    assert.match(glob, /^[\w-]+\/\*$/, `unsupported workspace glob ${glob}`);
    const dir = glob.slice(0, -2);
    return readdirSync(new URL(`${dir}/`, root), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(new URL(`${dir}/${d.name}/package.json`, root)))
      .map((d) => `${dir}/${d.name}/package.json`);
  });
}

/** Every tracked Dockerfile that copies manifests one by one and then installs with --frozen-lockfile. */
const DOCKERFILES = execFileSync('git', ['ls-files', '*Dockerfile'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean)
  .filter((file) => {
    const text = readFileSync(new URL(file, root), 'utf8');
    return (
      /^COPY \S+\/package\.json \S+\/package\.json$/m.test(text) &&
      text.includes('pnpm install --frozen-lockfile')
    );
  });

test('the manifest check finds the api, web and bootstrap images', () => {
  assert.ok(DOCKERFILES.includes('apps/api/Dockerfile'));
  assert.ok(DOCKERFILES.includes('apps/workspace/Dockerfile'));
  assert.ok(DOCKERFILES.includes('apps/portal/Dockerfile'));
  assert.ok(DOCKERFILES.includes('tools/seed-zitadel/Dockerfile'));
});

for (const file of DOCKERFILES) {
  test(`${file} copies every workspace manifest before its frozen install`, () => {
    const text = readFileSync(new URL(file, root), 'utf8');
    const install = text.indexOf('pnpm install --frozen-lockfile');
    assert.ok(install >= 0, `${file} has no frozen install`);
    // Only manifests copied in the same stage, before the install, reach it.
    // -1 when the stage's FROM is the file's first line: the stage then starts at 0.
    const stage = Math.max(0, text.lastIndexOf('\nFROM ', install));
    const beforeInstall = text.slice(stage, install);
    const copied = new Set(
      [...beforeInstall.matchAll(/^COPY (\S+\/package\.json) \1$/gm)].map((m) => m[1]),
    );
    const missing = workspaceManifests().filter((m) => !copied.has(m));
    assert.deepEqual(missing, [], `${file} does not copy ${missing.join(', ')}`);
  });
}
