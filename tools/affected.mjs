#!/usr/bin/env node
// Change detection for CI and QA: which areas does a diff touch? (Kuu 2026-11-24: run only what a PR affects.)
//
//   node tools/affected.mjs --base <sha> --head <sha> [--event pull_request] [--github-output]
//   node tools/affected.mjs --files a,b,c            (test helper: skip git)
//
// A changed workspace package marks itself and every package that depends on it (the pnpm
// `--filter "...[base]"` rule), read straight from the package.json files, so no install is needed.
// Same-commit skip (CI and QA): a push or pull_request run whose head commit already has a push-event run of the same
// workflow that finished with `success` selects nothing, so a commit that is fully green never runs twice. It reads the
// Actions API (env BOS_SKIP_SHA, BOS_SKIP_WORKFLOW, GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_RUN_ID) and never keys on
// check-run names: a pull request's `checks` job is green after testing a subset. It does not skip on a run that is in
// progress, failed, cancelled or missing, on a run from a pull request (it may have tested only the affected part), or
// on a scheduled or manual run. An API error means no skip.
// Fail safe: a shared root, a gate script, infrastructure, @bos/contracts, @bos/db, or any path this script cannot
// place, runs everything. Events other than pull_request (push, schedule, workflow_dispatch) always run everything.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Workspace packages (pnpm-workspace.yaml: apps/*, packages/*, tools/*) with their @bos dependencies.
export function loadWorkspace(root = REPO_ROOT) {
  const packages = [];
  for (const parent of ['apps', 'packages', 'tools']) {
    const parentDir = join(root, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      const manifest = join(parentDir, entry.name, 'package.json');
      if (!entry.isDirectory() || !existsSync(manifest)) continue;
      const json = JSON.parse(readFileSync(manifest, 'utf8'));
      packages.push({
        name: json.name,
        dir: `${parent}/${entry.name}`,
        deps: Object.keys({
          ...json.dependencies,
          ...json.devDependencies,
          ...json.peerDependencies,
          ...json.optionalDependencies,
        }),
      });
    }
  }
  const names = new Set(packages.map((p) => p.name));
  return packages.map((p) => ({ ...p, deps: p.deps.filter((d) => names.has(d)) }));
}

// Whole-repo, no package owner: these decide how every package is built, checked or shipped.
const FULL_PREFIXES = ['.github/', 'infra/', 'tools/', 'perf/'];
const FULL_FILES = new Set([
  'pnpm-lock.yaml',
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.base.json',
  'eslint.config.mjs',
  '.prettierrc.json',
  '.prettierignore',
  '.editorconfig',
  '.nvmrc',
  '.gitleaks.toml',
  '.gitattributes',
  '.dockerignore',
  '.env.example',
]);
// A change here can reach every package that depends on it, and both apps serve the same API and database.
const FULL_PACKAGES = new Set(['@bos/contracts', '@bos/db']);

const DOC_FILE = /\.(md|mdx)$/i;
const DOC_PREFIXES = ['docs/'];
const DOC_FILES = new Set(['LICENSE', 'CODEOWNERS']);

function isDoc(file) {
  return DOC_FILES.has(file) || DOC_FILE.test(file) || DOC_PREFIXES.some((p) => file.startsWith(p));
}

function ownerOf(file, packages) {
  return packages
    .filter((p) => file.startsWith(`${p.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0];
}

// Every package that changed, plus everything that depends on one, transitively.
export function withDependents(changed, packages) {
  const out = new Set(changed);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of packages) {
      if (!out.has(p.name) && p.deps.some((d) => out.has(d))) {
        out.add(p.name);
        grew = true;
      }
    }
  }
  return out;
}

const ALL = {
  skip: false,
  full: true,
  api: true,
  workspace: true,
  portal: true,
  docs: true,
  db: true,
  docker: true,
  'docker-api': true,
  'docker-workspace': true,
  'docker-portal': true,
  'docker-docs': true,
  'docker-login': true,
  web: true,
  'qa-workspace': true,
  'qa-portal': true,
  'docs-only': false,
};

// Did a push-event run of this workflow already finish green for this commit? `runs` is the `workflow_runs` array of the
// Actions API; the API is asked for exactly these runs, and they are checked again here so a loose answer cannot skip.
export function sameCommitGreen({ runs, sha, currentRunId }) {
  if (!sha) return false;
  return runs.some(
    (r) =>
      r.event === 'push' &&
      r.status === 'completed' &&
      r.conclusion === 'success' &&
      r.head_sha === sha &&
      String(r.id) !== String(currentRunId),
  );
}

// An empty selection: every job is skipped and `ci required` / `qa required` still report success.
export function nothingToRun(reason) {
  return {
    ...Object.fromEntries(Object.keys(ALL).map((k) => [k, false])),
    skip: true,
    reason,
    packages: [],
  };
}

async function greenPushRuns({ repo, token, workflow, sha }) {
  const api = process.env.GITHUB_API_URL || 'https://api.github.com';
  const query = new URLSearchParams({
    head_sha: sha,
    event: 'push',
    status: 'success',
    per_page: '100',
  });
  const response = await fetch(`${api}/repos/${repo}/actions/workflows/${workflow}/runs?${query}`, {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': '2022-11-28',
    },
  });
  if (!response.ok) throw new Error(`the Actions API answered ${response.status}`);
  return (await response.json()).workflow_runs ?? [];
}

export function affected(files, packages, { event = 'pull_request' } = {}) {
  const everything = (reason, packageNames = packages.map((p) => p.name)) => ({
    ...ALL,
    reason,
    packages: packageNames,
  });
  if (event !== 'pull_request') return everything(`${event} runs everything`);
  const changedFiles = files.map((f) => f.trim()).filter(Boolean);
  if (changedFiles.length === 0) return everything('no changed files found (fail safe)');

  const changedPackages = new Set();
  for (const file of changedFiles) {
    // Shared roots first: a .txt or .md under .github/ or infra/ is still a gate input.
    if (FULL_FILES.has(file) || FULL_PREFIXES.some((p) => file.startsWith(p)))
      return everything(`${file} is a shared root`);
    if (isDoc(file)) continue;
    const owner = ownerOf(file, packages);
    if (!owner) return everything(`${file} is not mapped to any area (fail safe)`);
    if (FULL_PACKAGES.has(owner.name)) return everything(`${owner.name} changed`);
    changedPackages.add(owner.name);
  }

  if (changedPackages.size === 0) {
    return {
      ...Object.fromEntries(Object.keys(ALL).map((k) => [k, false])),
      'docs-only': true,
      reason: 'docs only',
      packages: [],
    };
  }
  const set = withDependents(changedPackages, packages);
  const api = set.has('@bos/api');
  const workspace = set.has('@bos/workspace');
  const portal = set.has('@bos/portal');
  const docs = set.has('@bos/docs');
  const db = set.has('@bos/db');
  // Every app image copies every workspace package.json (apps/api/Dockerfile:23-35; the web images copy the whole
  // context), so a manifest change can break an image whose own app did not change.
  const manifestChanged = changedFiles.some((file) =>
    packages.some((p) => file === `${p.dir}/package.json`),
  );
  return {
    skip: false,
    full: false,
    api,
    workspace,
    portal,
    docs,
    db,
    web: workspace || portal || docs,
    docker: api || workspace || portal || docs || manifestChanged,
    // One flag per production image, so an app-only change does not rebuild the others. The login image is built from
    // infra/, which is a shared root: only a run of everything rebuilds it.
    'docker-api': api || manifestChanged,
    'docker-workspace': workspace || manifestChanged,
    'docker-portal': portal || manifestChanged,
    'docker-docs': docs || manifestChanged,
    'docker-login': false,
    // Both apps talk to the API, so an API change needs both browser suites; an app change needs its own.
    'qa-workspace': workspace || api,
    'qa-portal': portal || api,
    'docs-only': false,
    reason: `changed: ${[...changedPackages].join(', ')}`,
    // apps/workspace/src/test/forms-no-validate.test.ts scans apps/portal/src/**/*.tsx.
    packages: packages
      .map((p) => p.name)
      .filter((n) => set.has(n) || (portal && n === '@bos/workspace')),
  };
}

// Select suites on the trusted base. The QA workflow balances the selected workspace files
// after measuring runner availability, and keeps quarantine informational.
export function qaMatrix(result, { quarantine = '' } = {}) {
  const ws = result['qa-workspace'];
  const include = [];
  if (ws || result['qa-portal'])
    include.push({ mode: 'specs', id: '1', shard: '1/1', ws, portal: true });
  if (ws && quarantine.trim())
    include.push({ mode: 'quarantined', id: '-', shard: '1/1', ws: true, portal: false });
  return { include };
}

function readQuarantine() {
  const file = join(REPO_ROOT, '.github/qa/quarantine.txt');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

function isAncestor(base, head) {
  try {
    git('merge-base', '--is-ancestor', base, head);
    return true;
  } catch {
    return false;
  }
}

function git(...args) {
  return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8' });
}

function parseArgs(argv) {
  const out = { event: process.env.GITHUB_EVENT_NAME || 'pull_request' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--github-output') out.githubOutput = true;
    else if (a === '--base') out.base = argv[++i];
    else if (a === '--head') out.head = argv[++i];
    else if (a === '--event') out.event = argv[++i];
    else if (a === '--files') out.files = argv[++i].split(',');
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const packages = loadWorkspace();
  let files = args.files;
  let event = args.event;
  if (!files) {
    try {
      if (!args.base) throw new Error('no --base');
      files = git(
        'diff',
        '--name-only',
        '--no-renames',
        `${args.base}...${args.head || 'HEAD'}`,
      ).split('\n');
    } catch (error) {
      console.error(`affected: cannot diff (${error.message}); running everything`);
      files = [];
      event = 'pull_request';
    }
  }
  let result = affected(files, packages, { event });
  const sha = process.env.BOS_SKIP_SHA;
  const workflow = process.env.BOS_SKIP_WORKFLOW;
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  // Decided from the event the run really has: the "cannot diff" fallback above rewrites `event`, and a scheduled or
  // manual run (no --base) must never skip. A pull request run tests the merge of its head into the base, which is the
  // head's own tree only when the base is an ancestor of the head: otherwise a green push run of the head proves nothing.
  const mayAsk =
    args.event === 'push' ||
    (args.event === 'pull_request' &&
      Boolean(args.base && args.head) &&
      isAncestor(args.base, args.head));
  if (sha && workflow && repo && token && mayAsk) {
    try {
      const runs = await greenPushRuns({ repo, token, workflow, sha });
      if (sameCommitGreen({ runs, sha, currentRunId: process.env.GITHUB_RUN_ID }))
        result = nothingToRun(`${sha.slice(0, 9)} already passed ${workflow} on a push run`);
    } catch (error) {
      console.error(`affected: cannot read earlier runs (${error.message}); running as selected`);
    }
  }
  const matrix = qaMatrix(result, { quarantine: readQuarantine() });
  const lines = {
    ...Object.fromEntries(
      Object.entries(result)
        .filter(([k]) => k !== 'packages' && k !== 'reason')
        .map(([k, v]) => [k, String(v)]),
    ),
    'qa-matrix': JSON.stringify(matrix),
    packages: result.packages.join(' '),
  };
  console.log(`affected: ${result.reason}`);
  for (const [k, v] of Object.entries(lines)) console.log(`${k}=${v}`);
  if (args.githubOutput && process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `${Object.entries(lines)
        .map(([k, v]) => `${k}=${v}`)
        .join('\n')}\n`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
