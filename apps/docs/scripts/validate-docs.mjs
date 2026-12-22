import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contentRoot = path.resolve(__dirname, '../content');

const VALID_TYPES = new Set(['overview', 'how-to', 'quickstart', 'portal', 'reference']);
const VALID_APPS = new Set(['workspace', 'portal-customer', 'portal-vendor', 'shared']);
const VALID_MODULES = new Set([
  'getting-started',
  'work',
  'crm',
  'sales',
  'purchasing',
  'inventory',
  'projects',
  'people',
  'finance',
  'insights',
  'settings',
  'portal',
]);
const VALID_ROLES = new Set([
  'all-staff',
  'founder',
  'management',
  'finance',
  'accountant',
  'sales',
  'marketing',
  'pmo',
  'operations_head',
  'procurement',
  'warehouse',
  'operations_officer',
  'hr',
  'customer_admin',
  'customer_user',
  'vendor_user',
]);

const RAW_PERM_RE = /\b[a-z]+\.[a-z_]+\.(read|write|create|approve|override|export)\b/;

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && entry.name.endsWith('.json')) out.push(full);
  }
  return out;
}

const files = walk(contentRoot);
const errors = [];
const warnings = [];
const slugs = new Map();
const counts = { overview: 0, 'how-to': 0, quickstart: 0, portal: 0, reference: 0, draft: 0 };

for (const file of files) {
  const rel = path
    .relative(contentRoot, file)
    .replace(/\\/g, '/')
    .replace(/\.json$/, '');
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    errors.push(`${rel}: invalid JSON (${err.message})`);
    continue;
  }
  const fm = doc?.frontmatter;
  if (!fm || typeof fm !== 'object') {
    errors.push(`${rel}: missing frontmatter`);
    continue;
  }
  if (fm.slug !== rel) errors.push(`${rel}: frontmatter.slug "${fm.slug}" != path "${rel}"`);
  if (slugs.has(fm.slug)) errors.push(`${rel}: duplicate slug "${fm.slug}"`);
  slugs.set(fm.slug, fm.status ?? 'published');

  if (!fm.title || fm.title.length < 4 || fm.title.length > 100)
    errors.push(`${rel}: title length invalid (${fm.title?.length ?? 0})`);
  if (!fm.description || fm.description.length < 12 || fm.description.length > 220)
    errors.push(`${rel}: description length invalid (${fm.description?.length ?? 0})`);
  if (!VALID_TYPES.has(fm.type)) errors.push(`${rel}: invalid type "${fm.type}"`);
  if (!VALID_APPS.has(fm.app)) errors.push(`${rel}: invalid app "${fm.app}"`);
  if (!VALID_MODULES.has(fm.module)) errors.push(`${rel}: invalid module "${fm.module}"`);
  if (!Array.isArray(fm.roles) || fm.roles.length < 1)
    errors.push(`${rel}: roles must be non-empty array`);
  else {
    for (const r of fm.roles) {
      if (!VALID_ROLES.has(r)) errors.push(`${rel}: invalid role "${r}"`);
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fm.lastVerified ?? ''))
    errors.push(`${rel}: invalid lastVerified "${fm.lastVerified}"`);

  if (VALID_TYPES.has(fm.type)) counts[fm.type] += 1;
  if (fm.status === 'draft') counts.draft += 1;

  // Portal hygiene check
  if (rel.startsWith('portal/')) {
    if (fm.app !== 'portal-customer' && fm.app !== 'portal-vendor') {
      errors.push(`${rel}: portal doc must have app portal-customer or portal-vendor`);
    }
    if (Array.isArray(fm.permissions) && fm.permissions.length > 0) {
      errors.push(`${rel}: portal doc must have empty permissions[]`);
    }
    const blob = JSON.stringify({
      title: fm.title,
      description: fm.description,
      body: doc.bodyMarkdown,
      steps: doc.steps,
    });
    if (RAW_PERM_RE.test(blob))
      warnings.push(`${rel}: portal doc contains raw permission-like token`);
    if (blob.includes('/docs/workspace/'))
      errors.push(`${rel}: portal doc links to /docs/workspace/`);
  }
}

// Check internal related links
for (const file of files) {
  const rel = path
    .relative(contentRoot, file)
    .replace(/\\/g, '/')
    .replace(/\.json$/, '');
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(doc.related)) {
      for (const r of doc.related) {
        if (r?.slug && !slugs.has(r.slug)) {
          warnings.push(`${rel}: related slug "${r.slug}" not found`);
        }
      }
    }
  } catch {
    // already reported
  }
}

console.log(`Scanned ${files.length} docs:`, counts);
console.log(`Errors: ${errors.length}, Warnings: ${warnings.length}`);
for (const e of errors.slice(0, 40)) console.error('ERROR:', e);
for (const w of warnings.slice(0, 20)) console.warn('WARN:', w);
process.exit(errors.length > 0 ? 1 : 0);
