// Static activity coverage inventory for Business OS Workspace and Portal.
// Walks both Next.js app trees, derives canonical RouteCodes (<=64 ASCII chars),
// marks prohibited surfaces excluded, classifies Wave 1 pilot routes as `enforced`
// and remaining eligible routes as `baseline`, and writes/checks docs/activity-coverage.json.
//
// Usage:
//   node tools/activity/inventory.mjs          # write docs/activity-coverage.json
//   node tools/activity/inventory.mjs --check  # fail if drifted, duplicated or missing enforced edges
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUTPUT_PATH = path.join(REPO_ROOT, 'docs', 'activity-coverage.json');

const SURFACES = [
  { surface: 'workspace', appDir: path.join(REPO_ROOT, 'apps', 'workspace', 'src', 'app') },
  { surface: 'portal', appDir: path.join(REPO_ROOT, 'apps', 'portal', 'src', 'app') },
];

/** Exact route patterns that carry Wave 1 enforced semantics and control coverage. */
const ENFORCED_ROUTES = new Map([
  ['workspace:/leads', ['page:commit', 'control:activate', 'selection:choose', 'result:visible']],
  ['workspace:/leads/new', ['page:commit', 'form:begin', 'form:change', 'form:submit', 'selection:choose', 'validation:invalid', 'result:success', 'result:failure', 'result:unknown']],
  ['workspace:/leads/:id', ['page:commit', 'form:change', 'form:submit', 'error:action_missing', 'error:recovered', 'result:visible']],
  ['portal:/invoices', ['page:commit', 'selection:choose', 'file:download', 'file:preview', 'result:visible']],
  ['portal:/invoices/:id', ['page:commit', 'file:download', 'file:preview', 'result:visible']],
  ['portal:/projects', ['page:commit', 'control:activate', 'result:visible']],
  ['portal:/projects/:id', ['page:commit', 'control:activate', 'file:upload', 'result:visible']],
  ['portal:/vendor/rfqs', ['page:commit', 'control:activate', 'result:visible']],
  ['portal:/vendor/rfqs/:id', ['page:commit', 'control:activate', 'result:visible']],
  ['portal:/vendor/rfqs/:id/quote', ['page:commit', 'selection:choose', 'file:upload', 'job:queued', 'job:completed', 'form:submit', 'result:success', 'result:failure']],
]);

/** Patterns excluded from browser diagnostics (auth, dev, diagnostics viewer, API handlers). */
function exclusionReason(surface, pattern, relFile) {
  if (relFile.endsWith('/route.ts') || relFile.endsWith('/route.dev.ts')) return 'api_or_route_handler';
  if (pattern === '/dev' || pattern.startsWith('/dev/')) return 'dev_only_surface';
  if (pattern === '/auth' || pattern.startsWith('/auth/')) return 'auth_surface';
  if (pattern === '/login' || pattern.startsWith('/login/')) return 'auth_surface';
  if (pattern === '/callback' || pattern.startsWith('/callback/')) return 'auth_callback';
  if (pattern === '/signed-out' || pattern.startsWith('/signed-out/')) return 'auth_surface';
  if (['/settings/telemetry', '/telemetry', '/vendor/telemetry'].includes(pattern)) return 'privacy_preference';
  if (pattern === '/staff-only') return 'access_gate';
  if (pattern === '/settings/diagnostics' || pattern.startsWith('/settings/diagnostics/')) {
    return 'diagnostics_viewer';
  }
  if (surface === 'portal' && (pattern === '/no-access' || pattern.startsWith('/no-access/'))) {
    return 'access_gate';
  }
  return null;
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function toRoutePattern(relDir) {
  if (!relDir || relDir === '.') return '/';
  const parts = relDir
    .split('/')
    .filter((seg) => seg && !(seg.startsWith('(') && seg.endsWith(')')))
    .map((seg) => {
      if (seg.startsWith('[[...') && seg.endsWith(']]')) return `*${seg.slice(5, -2)}`;
      if (seg.startsWith('[...') && seg.endsWith(']')) return `*${seg.slice(4, -1)}`;
      if (seg.startsWith('[') && seg.endsWith(']')) return `:${seg.slice(1, -1)}`;
      return seg;
    });
  return `/${parts.join('/')}`;
}

export function deriveRouteCode(surface, pattern) {
  const prefix = surface === 'workspace' ? 'ws' : 'pt';
  if (pattern === '/') return `${prefix}.root`;
  const body = pattern
    .slice(1)
    .split('/')
    .map((seg) => {
      if (seg.startsWith('*')) return 'wild';
      if (seg.startsWith(':')) return 'id';
      return seg.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'seg';
    })
    .join('.');
  const candidate = `${prefix}.${body}`;
  if (candidate.length <= 64) return candidate;
  const hash = createHash('sha256').update(`${surface}:${pattern}`).digest('hex').slice(0, 8);
  return `${candidate.slice(0, 55).replace(/\.+$/, '')}.${hash}`;
}

function countPattern(content, regex) {
  return (content.match(regex) ?? []).length;
}

function detectFileFeatures(content) {
  return {
    hasForm: /<form\b|useActionState|onSubmit=/.test(content),
    hasUpload: /type=["']file["']|FormData|upload/i.test(content),
    hasDownload: /download|Blob\(|createObjectURL/.test(content),
    hasServerAction: /'use server'|"use server"/.test(content),
    interactiveCount: countPattern(content, /<(?:button|Button|Link|a|input|select|textarea)\b/g),
  };
}

export function buildInventory() {
  const routes = [];
  const boundaries = [];
  const seenCodes = new Map();

  for (const { surface, appDir } of SURFACES) {
    const files = walkFiles(appDir).sort((a, b) => a.localeCompare(b));
    for (const file of files) {
      const rel = path.relative(appDir, file).split(path.sep).join('/');
      const base = path.basename(rel);
      const dir = path.posix.dirname(rel);
      const pattern = toRoutePattern(dir);

      if (base === 'error.tsx' || base === 'global-error.tsx') {
        boundaries.push({ surface, routePattern: pattern, file: `apps/${surface}/src/app/${rel}`, kind: base });
        continue;
      }

      if (base !== 'page.tsx' && base !== 'route.ts' && base !== 'route.dev.ts') continue;
      if (base === 'page.tsx') {
        const excluded = exclusionReason(surface, pattern, rel);
        let code = deriveRouteCode(surface, pattern);
        if (seenCodes.has(code)) {
          const hash = createHash('sha256').update(`${surface}:${pattern}`).digest('hex').slice(0, 8);
          code = `${code.slice(0, 55)}.${hash}`;
        }
        seenCodes.set(code, `${surface}:${pattern}`);
        const content = readFileSync(file, 'utf8');
        const features = detectFileFeatures(content);
        const key = `${surface}:${pattern}`;
        const enforcedEdges = ENFORCED_ROUTES.get(key);
        const tier = excluded ? 'excluded' : enforcedEdges ? 'enforced' : 'baseline';
        routes.push({
          surface,
          routePattern: pattern,
          routeCode: code,
          file: `apps/${surface}/src/app/${rel}`,
          tier,
          semanticOwner: enforcedEdges ? 'pilot' : excluded ? 'none' : 'generic',
          expectedEdges: enforcedEdges ?? (excluded ? [] : ['page:commit']),
          exclusionReason: excluded,
          testId: enforcedEdges ? `activity:${code}` : null,
          ...features,
        });
      }
    }
  }

  routes.sort((a, b) => a.surface.localeCompare(b.surface) || a.routePattern.localeCompare(b.routePattern));
  boundaries.sort((a, b) => a.surface.localeCompare(b.surface) || a.file.localeCompare(b.file));

  const counts = {
    totalPages: routes.length,
    workspacePages: routes.filter((r) => r.surface === 'workspace').length,
    portalPages: routes.filter((r) => r.surface === 'portal').length,
    enforced: routes.filter((r) => r.tier === 'enforced').length,
    baseline: routes.filter((r) => r.tier === 'baseline').length,
    excluded: routes.filter((r) => r.tier === 'excluded').length,
    errorBoundaries: boundaries.length,
  };

  return { version: 1, counts, routes, boundaries };
}

function validateInventory(inv) {
  const errors = [];
  const codes = new Set();
  for (const r of inv.routes) {
    if (!/^[a-z0-9._-]{1,64}$/.test(r.routeCode)) {
      errors.push(`Invalid routeCode "${r.routeCode}" for ${r.surface}:${r.routePattern}`);
    }
    if (codes.has(r.routeCode)) {
      errors.push(`Duplicate routeCode "${r.routeCode}"`);
    }
    codes.add(r.routeCode);
    if (r.tier === 'enforced' && (!Array.isArray(r.expectedEdges) || r.expectedEdges.length === 0)) {
      errors.push(`Enforced route missing expectedEdges: ${r.surface}:${r.routePattern}`);
    }
  }
  for (const key of ENFORCED_ROUTES.keys()) {
    if (!inv.routes.some(r => r.tier === 'enforced' && key === `${r.surface}:${r.routePattern}`)) {
      errors.push(`Missing enforced page: ${key}`);
    }
  }
  return errors;
}

if (process.argv[1] && import.meta.url === `file://${path.resolve(process.argv[1]).replace(/\\/g, '/')}` || process.argv[1]?.endsWith('inventory.mjs')) {
  const inventory = buildInventory();
  const errors = validateInventory(inventory);
  if (errors.length > 0) {
    for (const e of errors) console.error(`activity-inventory: ${e}`);
    process.exit(1);
  }
  const serialized = `${JSON.stringify(inventory, null, 2)}\n`;
  if (process.argv.includes('--check')) {
    if (!existsSync(OUTPUT_PATH)) {
      console.error(`activity-inventory: missing ${path.relative(REPO_ROOT, OUTPUT_PATH)}`);
      process.exit(1);
    }
    const existing = readFileSync(OUTPUT_PATH, 'utf8');
    if (existing !== serialized) {
      console.error(`activity-inventory: ${path.relative(REPO_ROOT, OUTPUT_PATH)} is out of date. Run: node tools/activity/inventory.mjs`);
      process.exit(1);
    }
    console.log(`activity-inventory: OK (${inventory.counts.totalPages} pages: ${inventory.counts.enforced} enforced, ${inventory.counts.baseline} baseline, ${inventory.counts.excluded} excluded)`);
  } else {
    writeFileSync(OUTPUT_PATH, serialized, 'utf8');
    console.log(`activity-inventory: wrote ${path.relative(REPO_ROOT, OUTPUT_PATH)} (${inventory.counts.totalPages} pages: ${inventory.counts.enforced} enforced, ${inventory.counts.baseline} baseline, ${inventory.counts.excluded} excluded, ${inventory.counts.errorBoundaries} error boundaries)`);
  }
}
