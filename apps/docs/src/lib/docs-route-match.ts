import type {
  AnnotationBox,
  BlockedIssue,
  DemoChapter,
  DocApp,
  DocRecord,
  DocRole,
  DocType,
  ShotSpec,
  StepItem,
} from './docs-schema';

export interface GuideDemoPayload {
  webmSrc?: string;
  mp4Src?: string;
  posterSrc?: string;
  durationSec: number;
  caption?: string;
  chapters: DemoChapter[];
}

export interface GuideStepPayload extends StepItem {
  id: string;
  title: string;
  summary: string;
  uiTargets: string[];
  callout?: {
    tone: 'info' | 'warning' | 'success' | 'error';
    title?: string;
    body: string;
  };
  shot?: Omit<ShotSpec, 'annotations'> & {
    annotations: AnnotationBox[];
  };
}

export interface GuidePayload {
  slug: string;
  title: string;
  shortTitle?: string;
  description: string;
  type: DocType;
  app: DocApp;
  estimatedMinutes?: number;
  roles: DocRole[];
  permissions: string[];
  appRoute?: string;
  demo?: GuideDemoPayload;
  steps: GuideStepPayload[];
  blockedIssues: BlockedIssue[];
  docsUrl: string;
}

export interface MatchGuidesOptions {
  app: 'workspace' | 'portal';
  route: string;
  view?: string | undefined;
}

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEGMENT = /^\d+$/;

function normalizeRouteSegment(segment: string): string {
  if (UUID_SEGMENT.test(segment) || NUMERIC_SEGMENT.test(segment)) return '[id]';
  return segment;
}

function stripQueryAndHash(pathname: string): string {
  let path = pathname.trim();
  const queryIndex = path.indexOf('?');
  const hashIndex = path.indexOf('#');
  let cut = path.length;
  if (queryIndex >= 0 && queryIndex < cut) cut = queryIndex;
  if (hashIndex >= 0 && hashIndex < cut) cut = hashIndex;
  path = path.slice(0, cut);
  return path;
}

export function normalizeAppRoute(pathname: string): string {
  let path = stripQueryAndHash(pathname);
  if (!path.startsWith('/')) path = `/${path}`;
  const segments = path
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(normalizeRouteSegment);
  return segments.length > 0 ? `/${segments.join('/')}` : '/';
}

interface ParsedAppRoute {
  basePath: string;
  view: string | undefined;
}

function parseAppRoute(appRoute: string): ParsedAppRoute | null {
  const trimmed = appRoute.trim();
  if (!trimmed) return null;
  const queryIndex = trimmed.indexOf('?');
  let view: string | undefined;
  if (queryIndex >= 0) {
    const hashIndex = trimmed.indexOf('#', queryIndex);
    const query = trimmed.slice(queryIndex + 1, hashIndex >= 0 ? hashIndex : undefined);
    const rawView = new URLSearchParams(query).get('view');
    if (rawView !== null && rawView.trim().length > 0) view = rawView.trim();
  }
  return { basePath: normalizeAppRoute(trimmed), view };
}

function viewFromRoute(route: string): string | undefined {
  const queryIndex = route.indexOf('?');
  if (queryIndex < 0) return undefined;
  const hashIndex = route.indexOf('#', queryIndex);
  const query = route.slice(queryIndex + 1, hashIndex >= 0 ? hashIndex : undefined);
  const rawView = new URLSearchParams(query).get('view');
  return rawView !== null && rawView.trim().length > 0 ? rawView.trim() : undefined;
}

function normalizeView(view: string | undefined): string | undefined {
  if (view === undefined) return undefined;
  const trimmed = view.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function matchesApp(doc: DocRecord, app: MatchGuidesOptions['app'], route: string): boolean {
  const docApp = doc.frontmatter.app;
  if (app === 'workspace') return docApp === 'workspace' || docApp === 'shared';
  const vendorRoute = route === '/vendor' || route.startsWith('/vendor/');
  return vendorRoute ? docApp === 'portal-vendor' : docApp === 'portal-customer';
}

function hasDemoVideo(doc: DocRecord): boolean {
  return Boolean(doc.demo?.webmSrc || doc.demo?.mp4Src);
}

function isCreationFlow(doc: DocRecord, basePath: string): boolean {
  if (basePath.endsWith('/new')) return true;
  const slug = doc.frontmatter.slug.toLowerCase();
  const title = doc.frontmatter.title.toLowerCase();
  return slug.includes('create-a-') || title.includes('create ');
}

function isFlowType(doc: DocRecord, app: MatchGuidesOptions['app']): boolean {
  if (doc.frontmatter.type === 'how-to') return true;
  return app === 'portal' && doc.frontmatter.type === 'portal';
}

function buildDemoPayload(demo: NonNullable<DocRecord['demo']>): GuideDemoPayload {
  return {
    ...(demo.webmSrc !== undefined ? { webmSrc: demo.webmSrc } : {}),
    ...(demo.mp4Src !== undefined ? { mp4Src: demo.mp4Src } : {}),
    ...(demo.posterSrc !== undefined ? { posterSrc: demo.posterSrc } : {}),
    durationSec: demo.durationSec,
    ...(demo.caption !== undefined ? { caption: demo.caption } : {}),
    chapters: demo.chapters.map((chapter) => ({
      step: chapter.step,
      label: chapter.label,
      startSec: chapter.startSec,
    })),
  };
}

function buildAnnotationPayload(annotation: AnnotationBox): AnnotationBox {
  return {
    id: annotation.id,
    ...(annotation.stepNumber !== undefined ? { stepNumber: annotation.stepNumber } : {}),
    label: annotation.label,
    xPct: annotation.xPct,
    yPct: annotation.yPct,
    wPct: annotation.wPct,
    hPct: annotation.hPct,
    arrow: annotation.arrow,
    spotlight: annotation.spotlight,
  };
}

function buildShotPayload(shot: ShotSpec): ShotSpec {
  return {
    id: shot.id,
    src: shot.src,
    alt: shot.alt,
    ...(shot.caption !== undefined ? { caption: shot.caption } : {}),
    width: shot.width,
    height: shot.height,
    spotlightScrim: shot.spotlightScrim,
    annotations: shot.annotations.map(buildAnnotationPayload),
  };
}

function buildStepPayload(step: StepItem): GuideStepPayload {
  return {
    id: step.id,
    title: step.title,
    summary: step.summary,
    uiTargets: [...step.uiTargets],
    ...(step.callout
      ? {
          callout: {
            tone: step.callout.tone,
            ...(step.callout.title !== undefined ? { title: step.callout.title } : {}),
            body: step.callout.body,
          },
        }
      : {}),
    ...(step.shot ? { shot: buildShotPayload(step.shot) } : {}),
  };
}

function buildGuidePayload(doc: DocRecord): GuidePayload {
  const fm = doc.frontmatter;
  const payload: GuidePayload = {
    slug: fm.slug,
    title: fm.title,
    description: fm.description,
    type: fm.type,
    app: fm.app,
    roles: [...fm.roles],
    permissions: [...fm.permissions],
    steps: doc.steps.map(buildStepPayload),
    blockedIssues: doc.blockedIssues.map((issue) => ({
      question: issue.question,
      answer: issue.answer,
    })),
    docsUrl: `/docs/${fm.slug}`,
  };
  if (fm.shortTitle !== undefined) payload.shortTitle = fm.shortTitle;
  if (fm.estimatedMinutes !== undefined) payload.estimatedMinutes = fm.estimatedMinutes;
  if (fm.appRoute !== undefined) payload.appRoute = fm.appRoute;
  if (doc.demo) payload.demo = buildDemoPayload(doc.demo);
  return payload;
}

interface RankedGuide {
  doc: DocRecord;
  payload: GuidePayload;
  basePath: string;
  flowRank: number;
  viewRank: number;
  demoRank: number;
  creationRank: number;
}

export function matchGuidesForRoute(
  docs: DocRecord[],
  options: MatchGuidesOptions,
): GuidePayload[] {
  const normalizedRoute = normalizeAppRoute(options.route);
  const requestView = normalizeView(options.view) ?? viewFromRoute(options.route);
  const siblingNewPath = normalizedRoute === '/' ? '/new' : `${normalizedRoute}/new`;

  const ranked: RankedGuide[] = [];

  for (const doc of docs) {
    const fm = doc.frontmatter;
    if (fm.status !== 'published') continue;
    if (!matchesApp(doc, options.app, normalizedRoute)) continue;
    if (fm.appRoute === undefined) continue;

    const parsed = parseAppRoute(fm.appRoute);
    if (!parsed) continue;

    const exactMatch = parsed.basePath === normalizedRoute;
    const siblingNewMatch = parsed.basePath === siblingNewPath;
    if (!exactMatch && !siblingNewMatch) continue;

    ranked.push({
      doc,
      payload: buildGuidePayload(doc),
      basePath: parsed.basePath,
      flowRank: isFlowType(doc, options.app) ? 0 : 1,
      viewRank: requestView !== undefined && parsed.view === requestView ? 0 : 1,
      demoRank: hasDemoVideo(doc) ? 0 : 1,
      creationRank: isCreationFlow(doc, parsed.basePath) ? 0 : 1,
    });
  }

  ranked.sort((a, b) => {
    if (a.flowRank !== b.flowRank) return a.flowRank - b.flowRank;
    if (a.viewRank !== b.viewRank) return a.viewRank - b.viewRank;
    if (a.demoRank !== b.demoRank) return a.demoRank - b.demoRank;
    if (a.creationRank !== b.creationRank) return a.creationRank - b.creationRank;
    if (a.doc.frontmatter.order !== b.doc.frontmatter.order) {
      return a.doc.frontmatter.order - b.doc.frontmatter.order;
    }
    return a.doc.frontmatter.title.localeCompare(b.doc.frontmatter.title);
  });

  return ranked.map((entry) => entry.payload);
}
