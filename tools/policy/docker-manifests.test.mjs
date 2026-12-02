// Policy test: a Dockerfile that installs the pnpm workspace with --frozen-lockfile from copied manifests must copy
// every workspace package.json, or pnpm refuses the lockfile (ERR_PNPM_OUTDATED_LOCKFILE) once a new package lands.
// Run: node --test tools/policy/docker-manifests.test.mjs
import assert from 'node:assert/strict';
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

const DOCKERFILES = ['apps/api/Dockerfile', 'tools/seed-zitadel/Dockerfile'];

for (const file of DOCKERFILES) {
  test(`${file} copies every workspace manifest before its frozen install`, () => {
    const text = readFileSync(new URL(file, root), 'utf8');
    assert.match(text, /pnpm install --frozen-lockfile/);
    const copied = new Set([...text.matchAll(/^COPY (\S+\/package\.json) \1$/gm)].map((m) => m[1]));
    const missing = workspaceManifests().filter((m) => !copied.has(m));
    assert.deepEqual(missing, [], `${file} does not copy ${missing.join(', ')}`);
  });
}
