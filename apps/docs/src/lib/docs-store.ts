import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  DOC_MODULES,
  DocRecordSchema,
  MODULE_LABELS,
  ROLE_LABELS,
  type DocApp,
  type DocModule,
  type DocRecord,
  type DocRole,
  type DocType,
  type TocHeading,
} from './docs-schema';

export interface SidebarNavItem {
  slug: string;
  title: string;
  href: string;
  type: DocType;
  app: DocApp;
  module: DocModule;
  roles: DocRole[];
  estimatedMinutes?: number;
  order: number;
}

export interface SidebarNavGroup {
  id: string;
  label: string;
  scope: 'workspace' | 'quickstart' | 'portal-customer' | 'portal-vendor';
  items: SidebarNavItem[];
}

export interface SidebarNavData {
  workspace: SidebarNavGroup[];
  quickstarts: SidebarNavGroup[];
  portalCustomer: SidebarNavGroup[];
  portalVendor: SidebarNavGroup[];
}

export interface SearchIndexEntry {
  slug: string;
  href: string;
  title: string;
  shortTitle?: string;
  description: string;
  type: DocType;
  app: DocApp;
  module: DocModule;
  moduleLabel: string;
  roles: DocRole[];
  keywords: string[];
  estimatedMinutes?: number;
  appRoute?: string;
  searchText: string;
}

export interface ListDocsOptions {
  includeDrafts?: boolean;
}

const SAFE_SLUG_PATTERN = /^[a-z0-9][a-z0-9/_-]*$/;
const WORKSPACE_MODULE_ORDER: readonly DocModule[] = DOC_MODULES.filter((m) => m !== 'portal');

export function getContentDir(): string {
  const configured = process.env.DOCS_CONTENT_DIR;
  return configured ? path.resolve(configured) : path.resolve(process.cwd(), 'content');
}

export function normalizeSlug(raw: string): string {
  const trimmed = raw
    .trim()
    .replaceAll('\\', '/')
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('\0') ||
    !SAFE_SLUG_PATTERN.test(trimmed)
  ) {
    throw new Error(`Invalid doc slug: "${raw}"`);
  }
  return trimmed;
}

function slugToFilePath(slug: string): string {
  const root = getContentDir();
  const normalized = normalizeSlug(slug);
  const resolved = path.resolve(root, `${normalized}.json`);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error(`Doc slug escapes content directory: "${slug}"`);
  }
  return resolved;
}

export function slugifyHeading(input: string): string {
  const slug = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'section';
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

async function collectJsonFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (isEnoent(err)) return [];
    throw err;
  }

  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectJsonFiles(fullPath);
      files.push(...nested);
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      files.push(fullPath);
    }
  }
  return files;
}

async function readDocFile(filePath: string): Promise<DocRecord | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const json: unknown = JSON.parse(raw);
    const parsed = DocRecordSchema.safeParse(json);
    if (!parsed.success) {
      console.warn(`[docs-store] Skipping invalid doc file ${filePath}:`, parsed.error.issues);
      return null;
    }
    return parsed.data;
  } catch (err) {
    if (isEnoent(err)) return null;
    console.warn(`[docs-store] Failed to read doc file ${filePath}:`, err);
    return null;
  }
}

function compareDocs(a: DocRecord, b: DocRecord): number {
  const orderDiff = a.frontmatter.order - b.frontmatter.order;
  if (orderDiff !== 0) return orderDiff;
  return a.frontmatter.title.localeCompare(b.frontmatter.title);
}

export async function listDocs(options: ListDocsOptions = {}): Promise<DocRecord[]> {
  const { includeDrafts = true } = options;
  const files = await collectJsonFiles(getContentDir());
  const results: DocRecord[] = [];

  for (const file of files) {
    const doc = await readDocFile(file);
    if (!doc) continue;
    if (!includeDrafts && doc.frontmatter.status === 'draft') continue;
    results.push(doc);
  }

  results.sort(compareDocs);
  return results;
}

export async function getDocBySlug(slug: string): Promise<DocRecord | null> {
  let normalized: string;
  try {
    normalized = normalizeSlug(slug);
  } catch {
    return null;
  }

  const direct = await readDocFile(slugToFilePath(normalized));
  if (direct) return direct;

  // Fallback scan allows a file stored at a slightly different nested path to resolve by frontmatter.slug.
  const all = await listDocs({ includeDrafts: true });
  return all.find((doc) => doc.frontmatter.slug.toLowerCase() === normalized) ?? null;
}

export async function saveDoc(record: DocRecord): Promise<DocRecord> {
  const parsed = DocRecordSchema.parse(record);
  const normalizedSlug = normalizeSlug(parsed.frontmatter.slug);
  const normalizedRecord: DocRecord = {
    ...parsed,
    frontmatter: {
      ...parsed.frontmatter,
      slug: normalizedSlug,
    },
  };

  const targetPath = slugToFilePath(normalizedSlug);
  const dir = path.dirname(targetPath);
  await mkdir(dir, { recursive: true });

  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.tmp`);
  const payload = `${JSON.stringify(normalizedRecord, null, 2)}\n`;
  await writeFile(tmpPath, payload, 'utf8');
  await rename(tmpPath, targetPath);

  return normalizedRecord;
}

export async function deleteDoc(slug: string): Promise<boolean> {
  const normalized = normalizeSlug(slug);
  const targetPath = slugToFilePath(normalized);

  try {
    await unlink(targetPath);
    return true;
  } catch (err) {
    if (!isEnoent(err)) throw err;
  }

  // Fallback: locate matching frontmatter.slug inside content directory.
  const files = await collectJsonFiles(getContentDir());
  for (const file of files) {
    const doc = await readDocFile(file);
    if (doc && doc.frontmatter.slug.toLowerCase() === normalized) {
      await unlink(file);
      return true;
    }
  }
  return false;
}

function toNavItem(doc: DocRecord): SidebarNavItem {
  const fm = doc.frontmatter;
  const item: SidebarNavItem = {
    slug: fm.slug,
    title: fm.shortTitle ?? fm.title,
    href: `/docs/${fm.slug}`,
    type: fm.type,
    app: fm.app,
    module: fm.module,
    roles: fm.roles,
    order: fm.order,
  };
  if (fm.estimatedMinutes !== undefined) {
    item.estimatedMinutes = fm.estimatedMinutes;
  }
  return item;
}

function sortNavItems(items: SidebarNavItem[]): SidebarNavItem[] {
  return [...items].sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
}

export function buildSidebarNav(docs: DocRecord[]): SidebarNavData {
  const published = docs.filter((doc) => doc.frontmatter.status === 'published');

  const workspaceBuckets = new Map<DocModule, SidebarNavItem[]>();
  const quickstartItems: SidebarNavItem[] = [];
  const portalCustomerItems: SidebarNavItem[] = [];
  const portalVendorItems: SidebarNavItem[] = [];

  for (const doc of published) {
    const fm = doc.frontmatter;
    const item = toNavItem(doc);

    if (fm.app === 'portal-customer') {
      portalCustomerItems.push(item);
      continue;
    }
    if (fm.app === 'portal-vendor') {
      portalVendorItems.push(item);
      continue;
    }
    if (fm.type === 'quickstart') {
      quickstartItems.push(item);
      continue;
    }

    const bucket = workspaceBuckets.get(fm.module) ?? [];
    bucket.push(item);
    workspaceBuckets.set(fm.module, bucket);
  }

  const workspace: SidebarNavGroup[] = [];
  for (const mod of WORKSPACE_MODULE_ORDER) {
    const items = workspaceBuckets.get(mod);
    if (!items || items.length === 0) continue;
    workspace.push({
      id: `module-${mod}`,
      label: MODULE_LABELS[mod],
      scope: 'workspace',
      items: sortNavItems(items),
    });
  }

  // Include any portal-module docs assigned to workspace/shared app under Workspace.
  const sharedPortalModuleItems = workspaceBuckets.get('portal');
  if (sharedPortalModuleItems && sharedPortalModuleItems.length > 0) {
    workspace.push({
      id: 'module-portal',
      label: MODULE_LABELS.portal,
      scope: 'workspace',
      items: sortNavItems(sharedPortalModuleItems),
    });
  }

  const quickstarts: SidebarNavGroup[] =
    quickstartItems.length > 0
      ? [
          {
            id: 'role-quickstarts',
            label: 'Role Quickstarts',
            scope: 'quickstart',
            items: sortNavItems(quickstartItems),
          },
        ]
      : [];

  const portalCustomer: SidebarNavGroup[] =
    portalCustomerItems.length > 0
      ? [
          {
            id: 'portal-customer',
            label: 'Customer Portal',
            scope: 'portal-customer',
            items: sortNavItems(portalCustomerItems),
          },
        ]
      : [];

  const portalVendor: SidebarNavGroup[] =
    portalVendorItems.length > 0
      ? [
          {
            id: 'portal-vendor',
            label: 'Vendor Portal',
            scope: 'portal-vendor',
            items: sortNavItems(portalVendorItems),
          },
        ]
      : [];

  return {
    workspace,
    quickstarts,
    portalCustomer,
    portalVendor,
  };
}

function appendMarkdownHeadings(
  markdown: string,
  push: (title: string, depth: 2 | 3, id?: string) => void,
): void {
  if (!markdown.trim()) return;
  let inFence = false;
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('```') || line.startsWith('~~~')) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{2,3})\s+(.+?)\s*#*$/.exec(line);
    if (!match) continue;
    const hashes = match[1];
    const title = match[2];
    if (!hashes || !title) continue;
    push(title, hashes.length === 3 ? 3 : 2);
  }
}

export function extractTocHeadings(doc: DocRecord): TocHeading[] {
  const headings: TocHeading[] = [];
  const usedIds = new Map<string, number>();

  const push = (title: string, depth: 2 | 3, preferredId?: string) => {
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    const base = slugifyHeading(preferredId ?? cleanTitle);
    const seen = usedIds.get(base) ?? 0;
    usedIds.set(base, seen + 1);
    const id = seen === 0 ? base : `${base}-${seen + 1}`;
    headings.push({ id, title: cleanTitle, depth });
  };

  const { type } = doc.frontmatter;

  if (type === 'overview') {
    if (doc.atAGlance) push('At a glance', 2, 'at-a-glance');
    if (doc.anatomyShot) push('Screen anatomy', 2, 'screen-anatomy');
    if (doc.stateFlow.length > 0) push('Lifecycle & statuses', 2, 'lifecycle-statuses');
    if (doc.roleMatrix.length > 0 || doc.makerCheckerNote) {
      push('Permissions & rules', 2, 'permissions-rules');
    }
    if (doc.keyRules.length > 0) push('Key rules & gotchas', 2, 'key-rules');
    appendMarkdownHeadings(doc.bodyMarkdown, push);
    if (doc.steps.length > 0) {
      push('Step-by-step guide', 2, 'steps');
      doc.steps.forEach((step, idx) => {
        push(`${idx + 1}. ${step.title}`, 3, `step-${step.id}`);
      });
    }
  } else if (type === 'how-to') {
    if (doc.frontmatter.prerequisites.length > 0) push('Before you start', 2, 'before-you-start');
    if (doc.demo) push('Quick-watch preview', 2, 'quick-watch-preview');
    if (doc.steps.length > 0) {
      push('Step-by-step guide', 2, 'steps');
      doc.steps.forEach((step, idx) => {
        push(`${idx + 1}. ${step.title}`, 3, `step-${step.id}`);
      });
    }
    appendMarkdownHeadings(doc.bodyMarkdown, push);
    if (doc.outcome) push('Check it worked', 2, 'what-changes');
    if (doc.blockedIssues.length > 0) push('Common issues', 2, 'common-issues');
  } else if (type === 'quickstart') {
    if (doc.atAGlance) push('Role overview', 2, 'at-a-glance');
    if (doc.checklist.length > 0) push('First-day checklist', 2, 'first-day-checklist');
    if (doc.handoffs) push('Team handoffs', 2, 'handoffs');
    if (doc.keyRules.length > 0) push('Top role rules', 2, 'key-rules');
    appendMarkdownHeadings(doc.bodyMarkdown, push);
  } else if (type === 'portal') {
    if (doc.portalScope) push('What you can do here', 2, 'portal-scope');
    if (doc.demo) push('Quick-watch preview', 2, 'quick-watch-preview');
    if (doc.steps.length > 0) {
      push('Step-by-step guide', 2, 'steps');
      doc.steps.forEach((step, idx) => {
        push(`${idx + 1}. ${step.title}`, 3, `step-${step.id}`);
      });
    }
    appendMarkdownHeadings(doc.bodyMarkdown, push);
    if (doc.blockedIssues.length > 0) push('Common issues', 2, 'common-issues');
  } else {
    // reference
    if (doc.atAGlance) push('At a glance', 2, 'at-a-glance');
    appendMarkdownHeadings(doc.bodyMarkdown, push);
    if (doc.keyRules.length > 0) push('Key rules', 2, 'key-rules');
    if (doc.roleMatrix.length > 0) push('Permissions', 2, 'permissions-rules');
    if (doc.blockedIssues.length > 0) push('Common questions', 2, 'common-issues');
  }

  if (doc.related.length > 0) {
    push('Related guides', 2, 'related-guides');
  }

  return headings;
}

export function buildSearchIndex(docs: DocRecord[]): SearchIndexEntry[] {
  return docs
    .filter((doc) => doc.frontmatter.status === 'published')
    .sort(compareDocs)
    .map((doc) => {
      const fm = doc.frontmatter;
      const moduleLabel = MODULE_LABELS[fm.module];
      const roleLabels = fm.roles.map((r) => ROLE_LABELS[r]);
      const stepTitles = doc.steps.map((s) => s.title);
      const issueQuestions = doc.blockedIssues.map((i) => i.question);

      const searchParts = [
        fm.title,
        fm.shortTitle ?? '',
        fm.description,
        moduleLabel,
        fm.module,
        fm.type,
        fm.app,
        fm.appRoute ?? '',
        ...fm.roles,
        ...roleLabels,
        ...fm.keywords,
        ...stepTitles,
        ...issueQuestions,
      ];

      const entry: SearchIndexEntry = {
        slug: fm.slug,
        href: `/docs/${fm.slug}`,
        title: fm.title,
        description: fm.description,
        type: fm.type,
        app: fm.app,
        module: fm.module,
        moduleLabel,
        roles: fm.roles,
        keywords: fm.keywords,
        searchText: searchParts.join(' ').toLowerCase(),
      };
      if (fm.shortTitle !== undefined) {
        entry.shortTitle = fm.shortTitle;
      }
      if (fm.estimatedMinutes !== undefined) {
        entry.estimatedMinutes = fm.estimatedMinutes;
      }
      if (fm.appRoute !== undefined) {
        entry.appRoute = fm.appRoute;
      }
      return entry;
    });
}
