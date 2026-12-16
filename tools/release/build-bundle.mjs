#!/usr/bin/env node
// Build the release bundle for one tag. Usage:
//   node tools/release/build-bundle.mjs --tag vX.Y.Z --digests <digests.json> --out <dir>
//     [--repo-root <path>] [--prev-tag <tag>|none] [--registry ghcr.io/techrida]
// Exit 0: bundle written. Exit 1: validation failed; every violation is printed, the staging dir is kept and no
// tar.gz or SHA256SUMS is written. Exit 2: usage error (unknown or missing flag, malformed --tag).
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as lib from './lib.mjs';

const USAGE =
  'usage: node tools/release/build-bundle.mjs --tag vX.Y.Z --digests <digests.json> --out <dir> ' +
  '[--repo-root <path>] [--prev-tag <tag>|none] [--registry ghcr.io/techrida]';

function usageError(msg) {
  console.error(`error: ${msg}\n${USAGE}`);
  process.exit(2);
}

let args;
try {
  args = parseArgs({
    options: {
      tag: { type: 'string' },
      digests: { type: 'string' },
      out: { type: 'string' },
      'repo-root': { type: 'string' },
      'prev-tag': { type: 'string' },
      registry: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  }).values;
} catch (err) {
  usageError(err.message);
}
for (const k of ['tag', 'digests', 'out']) if (!args[k]) usageError(`--${k} is required`);
if (!lib.isValidTag(args.tag)) usageError(`--tag must match vX.Y.Z, got "${args.tag}"`);
const registry = (args.registry ?? lib.DEFAULT_REGISTRY).replace(/\/+$/, '');
if (!/^[a-z0-9.-]+(:\d+)?(\/[a-z0-9._-]+)*$/.test(registry))
  usageError(`--registry is malformed: "${registry}"`);

const tag = args.tag;
const repoRoot = path.resolve(args['repo-root'] ?? process.cwd());
const outDir = path.resolve(args.out);
const prevTag = args['prev-tag'] && args['prev-tag'] !== 'none' ? args['prev-tag'] : null;
const bundleName = `bos-release-${tag}`;
const stage = path.join(outDir, bundleName);
const tarPath = path.join(outDir, `${bundleName}.tar.gz`);
const sumsPath = path.join(outDir, 'SHA256SUMS');
const imagesPath = path.join(outDir, 'images.txt');
const here = import.meta.dirname;
const violations = [];

const repoFile = (rel) => path.join(repoRoot, rel);
const readIf = (rel) =>
  fs.existsSync(repoFile(rel)) ? fs.readFileSync(repoFile(rel), 'utf8') : null;
const git = (...a) =>
  execFileSync('git', ['-C', repoRoot, ...a], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const gitOk = (...a) => spawnSync('git', ['-C', repoRoot, ...a], { stdio: 'ignore' }).status === 0;
const gitShow = (ref, rel) => {
  const r = spawnSync('git', ['-C', repoRoot, 'show', `${ref}:${rel}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
};

function composeConfig(cwd, files) {
  const r = spawnSync(
    'docker',
    [
      'compose',
      ...files.flatMap((f) => ['-f', f]),
      '--profile',
      '*',
      'config',
      '--no-interpolate',
      '--no-path-resolution',
      '--format',
      'json',
    ],
    { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (r.error) return { error: `docker compose could not run: ${r.error.message}` };
  if (r.status !== 0) return { error: `docker compose config failed: ${r.stderr.trim()}` };
  return { model: JSON.parse(r.stdout) };
}

function walk(dir, base = '') {
  const out = [];
  for (const ent of fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = base ? `${base}/${ent.name}` : ent.name;
    out.push(rel);
    if (ent.isDirectory()) out.push(...walk(path.join(dir, ent.name), rel));
  }
  return out;
}

// Copy a file or directory into the stage. Symlinks are refused: they could point outside the bundle.
function copyInto(srcAbs, destAbs, label) {
  const st = fs.lstatSync(srcAbs);
  if (st.isSymbolicLink()) {
    violations.push(`symlink not allowed in bundle: ${label}`);
    return;
  }
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  if (st.isDirectory()) {
    fs.mkdirSync(destAbs, { recursive: true });
    for (const name of fs.readdirSync(srcAbs).sort())
      copyInto(path.join(srcAbs, name), path.join(destAbs, name), `${label}/${name}`);
  } else {
    fs.copyFileSync(srcAbs, destAbs);
    fs.chmodSync(destAbs, st.mode & 0o111 ? 0o755 : 0o644);
  }
}

// ---------------------------------------------------------------- inputs
let commit = 'UNKNOWN';
let date = 'UNKNOWN';
try {
  commit = git('rev-parse', 'HEAD');
  date = new Date(Number(git('log', '-1', '--format=%ct', 'HEAD')) * 1000)
    .toISOString()
    .slice(0, 10);
} catch {
  violations.push(`repo root ${repoRoot}: not a git checkout with a commit`);
}
if (prevTag && !gitOk('rev-parse', '--verify', '--quiet', `${prevTag}^{commit}`)) {
  violations.push(`--prev-tag ${prevTag}: no such tag or commit`);
}

let digests = null;
try {
  digests = JSON.parse(fs.readFileSync(path.resolve(args.digests), 'utf8'));
  violations.push(...lib.validateDigests(digests));
} catch (err) {
  violations.push(`digests: cannot read ${args.digests}: ${err.message}`);
}

const composeFiles = ['compose.yaml', 'compose.prod.yaml', 'compose.edge.yaml'].filter((f) =>
  fs.existsSync(path.join(repoRoot, lib.COMPOSE_DIR, f)),
);
for (const f of ['compose.yaml', 'compose.prod.yaml']) {
  if (!composeFiles.includes(f)) violations.push(`missing ${lib.COMPOSE_DIR}/${f}`);
}
const merged = composeConfig(
  repoRoot,
  composeFiles.map((f) => `${lib.COMPOSE_DIR}/${f}`),
);
const model = merged.model ?? { services: {} };
if (merged.error) violations.push(merged.error);

// compose.standalone.yaml replaces compose.edge.yaml (bos-dc.sh picks one by BOS_EDGE_MODE), so it is never merged
// into the model above: the two conflict on caddy's ports and trust. It ships too, and its own model (base + prod +
// standalone) gets the same pin, dev-service, dev-reference and mount checks below.
const STANDALONE = 'compose.standalone.yaml';
const hasStandalone = fs.existsSync(path.join(repoRoot, lib.COMPOSE_DIR, STANDALONE));
const standaloneFiles = hasStandalone ? ['compose.yaml', 'compose.prod.yaml', STANDALONE] : [];
let standaloneModel = null;
if (hasStandalone && merged.model) {
  const r = composeConfig(
    repoRoot,
    standaloneFiles.map((f) => `${lib.COMPOSE_DIR}/${f}`),
  );
  if (r.error) violations.push(`standalone: ${r.error}`);
  else standaloneModel = r.model;
}

// ---------------------------------------------------------------- stage
fs.mkdirSync(outDir, { recursive: true });
for (const p of [stage, tarPath, sumsPath, imagesPath])
  fs.rmSync(p, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'compose'), { recursive: true });

for (const f of [...composeFiles, ...(hasStandalone ? [STANDALONE] : [])])
  copyInto(path.join(repoRoot, lib.COMPOSE_DIR, f), path.join(stage, 'compose', f), `compose/${f}`);

const overlay = lib.buildReleaseOverlay(model, digests, { registry, tag, commit });
violations.push(...overlay.violations);
fs.writeFileSync(path.join(stage, 'compose', 'compose.release.yaml'), overlay.text);

// The model the bundle actually ships: the staged compose files with compose.release.yaml applied. Prove the
// overlay works (every mapped service pinned to its digest, no build), then check the pins independently of the
// image map. Env keys come from this model too, so keys only the overlay removes (BOS_IMAGE_TAG) drop out.
let stagedModel = null;
if (merged.model) {
  const staged = composeConfig(path.join(stage, 'compose'), [
    ...composeFiles,
    'compose.release.yaml',
  ]);
  if (staged.error) violations.push(`staged bundle: ${staged.error}`);
  else {
    stagedModel = staged.model;
    violations.push(
      ...lib.verifyPinnedModel(stagedModel, lib.expectedPins(model, digests, registry)),
      ...lib.stagedPinViolations(stagedModel, registry),
    );
  }
}
violations.push(...lib.devServiceViolations(stagedModel ?? model));
violations.push(...lib.devReferenceViolations(model));

// The standalone model with the same compose.release.yaml applied: every image pinned as in the edge model.
let stagedStandaloneModel = null;
if (standaloneModel) {
  const staged = composeConfig(path.join(stage, 'compose'), [
    ...standaloneFiles,
    'compose.release.yaml',
  ]);
  if (staged.error) violations.push(`staged standalone bundle: ${staged.error}`);
  else {
    stagedStandaloneModel = staged.model;
    violations.push(
      ...lib
        .verifyPinnedModel(
          stagedStandaloneModel,
          lib.expectedPins(standaloneModel, digests, registry),
        )
        .map((v) => `standalone: ${v}`),
      ...lib.stagedPinViolations(stagedStandaloneModel, registry).map((v) => `standalone: ${v}`),
    );
  }
  violations.push(
    ...lib
      .devServiceViolations(stagedStandaloneModel ?? standaloneModel)
      .map((v) => `standalone: ${v}`),
    ...lib.devReferenceViolations(standaloneModel).map((v) => `standalone: ${v}`),
  );
}

const mounts = [
  ...lib.collectMounts(model),
  ...(standaloneModel ? lib.collectMounts(standaloneModel) : []),
];
violations.push(...new Set(lib.mountViolations(mounts)));
for (const rel of lib.copyList(mounts)) {
  const src = path.join(repoRoot, 'infra', rel);
  if (!fs.existsSync(src)) {
    const users = mounts.filter((m) => m.rel === rel).map((m) => m.service);
    violations.push(
      `service ${[...new Set(users)].join(', ')}: mount source infra/${rel} does not exist`,
    );
    continue;
  }
  copyInto(src, path.join(stage, rel), rel);
}
for (const rel of lib.BUNDLE_SCRIPTS) {
  const src = path.join(repoRoot, 'infra', rel);
  if (!fs.existsSync(src)) {
    violations.push(`missing infra/${rel}: the server runbook runs it from the bundle`);
    continue;
  }
  copyInto(src, path.join(stage, rel), rel);
}

const envExampleText = readIf('.env.example');
const makeProdEnvText = readIf('infra/scripts/make-prod-env.sh');
if (envExampleText === null) violations.push('missing .env.example at the repo root');
if (makeProdEnvText === null) violations.push('missing infra/scripts/make-prod-env.sh');
const env = lib.buildEnvExample({
  // If the staged config failed, that is already a violation; the source model still gives a useful env.example.
  // Both shipped models: keys only standalone reads (CADDY_ACME_EMAIL) are listed, as optional.
  usage: lib.mergeEnvUsage(
    [stagedModel ?? model, stagedStandaloneModel ?? standaloneModel]
      .filter(Boolean)
      .map(lib.collectEnvUsage),
  ),
  exampleKeys: lib.parseEnvExample(envExampleText ?? ''),
  prodEnvKeys: lib.parseMakeProdEnvKeys(makeProdEnvText ?? ''),
  optionalEnvKeys: lib.parseMakeProdEnvOptionalKeys(makeProdEnvText ?? ''),
  tag,
});
violations.push(...env.violations);
fs.writeFileSync(path.join(stage, 'env.example'), env.text);

const images =
  digests && lib.validateDigests(digests).length === 0 ? lib.imagesList(registry, digests) : [];
if (images.length) fs.writeFileSync(imagesPath, `${images.join('\n')}\n`);

const migDir = 'packages/db/migrations';
let migrations = [];
{
  // -z: NUL-separated, unquoted paths. --no-renames: a rename shows as D + A, and the D is a violation.
  const gitArgs = prevTag
    ? ['diff', '-z', '--no-renames', '--name-status', `${prevTag}..HEAD`, '--', migDir]
    : ['ls-tree', '-z', '-r', '--name-only', 'HEAD', '--', `${migDir}/`];
  const r = spawnSync('git', ['-C', repoRoot, ...gitArgs], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) {
    // Never a silent "no migrations": the release notes would lie.
    const why = r.error ? r.error.message : r.stderr.trim() || `exit ${r.status}`;
    violations.push(`migrations: git ${gitArgs[0]} failed: ${why}`);
  } else {
    const result = lib.migrationChanges(r.stdout, prevTag);
    migrations = result.migrations;
    violations.push(...result.violations);
  }
}
const envDiff = prevTag
  ? lib.diffKeys(
      lib.envKeySet(
        gitShow(prevTag, '.env.example'),
        gitShow(prevTag, 'infra/scripts/make-prod-env.sh'),
      ),
      lib.envKeySet(envExampleText, makeProdEnvText),
    )
  : null;
// Manual steps: the tag's own file, then every per-unit fragment (tools/release/manual-steps/p7/*.md).
const tagSteps = readIf(`tools/release/manual-steps/${tag}.md`);
let fragmentSteps = '';
try {
  fragmentSteps = lib.joinManualStepFragments(repoFile('tools/release/manual-steps/p7'));
} catch (e) {
  violations.push(`manual steps: ${e.message}`);
}
const manualSteps = [tagSteps ?? '', fragmentSteps]
  .map((text) => text.trim())
  .filter((text) => text !== '')
  .join('\n\n');
const tmpl = fs.readFileSync(path.join(here, 'RELEASE.md.tmpl'), 'utf8');
fs.writeFileSync(
  path.join(stage, 'RELEASE.md'),
  lib.renderTemplate(
    tmpl,
    lib.releaseNotesVars({
      tag,
      commit,
      date,
      images,
      prevTag,
      migrations,
      envDiff,
      manualSteps,
      destructive: lib.destructiveUnits(fragmentSteps),
    }),
  ),
);

violations.push(...lib.devContentViolations(walk(stage)));

// ---------------------------------------------------------------- result
if (violations.length) {
  console.error(`release ${tag}: ${violations.length} violation(s); staging dir kept at ${stage}`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

const tarFile = path.join(outDir, `${bundleName}.tar`);
execFileSync(
  'tar',
  [
    '--sort=name',
    '--mtime=@0',
    '--owner=0',
    '--group=0',
    '--numeric-owner',
    '--mode=a+rX,u+w,go-w',
    '--format=gnu',
    '-cf',
    tarFile,
    '-C',
    outDir,
    bundleName,
  ],
  { env: { ...process.env, LC_ALL: 'C' }, stdio: 'inherit' },
);
execFileSync('gzip', ['-n', '-9', '-f', tarFile], { stdio: 'inherit' });

const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.writeFileSync(
  sumsPath,
  lib.sha256sumsText([
    { name: path.basename(tarPath), hash: sha(tarPath) },
    { name: path.basename(imagesPath), hash: sha(imagesPath) },
  ]),
);
console.log(`release ${tag}: wrote ${tarPath}, ${imagesPath}, ${sumsPath}`);
