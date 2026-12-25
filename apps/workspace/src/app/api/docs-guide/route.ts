import { routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PROXY_TIMEOUT_MS = 4_000;

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

function readUrlEnv(name: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return raw.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function rewriteGuideDocsUrl(guide: unknown, publicDocsBaseUrl: string | null): unknown {
  if (typeof guide !== 'object' || guide === null) return guide;
  const record = guide as Record<string, unknown>;
  const docsUrl = record.docsUrl;
  if (typeof docsUrl !== 'string' || !docsUrl.startsWith('/')) return guide;
  if (publicDocsBaseUrl === null) {
    const { docsUrl: _omitted, ...rest } = record;
    void _omitted;
    return rest;
  }
  return { ...record, docsUrl: `${publicDocsBaseUrl}${docsUrl}` };
}

function emptyGuides(): Response {
  return jsonResponse({ guides: [] });
}

export async function GET(request: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;

  const params = new URL(request.url).searchParams;
  const route = params.get('route');
  if (route === null || route.trim().length === 0 || !route.startsWith('/')) {
    return jsonResponse({ error: { message: 'That is not a page route.' } }, 400);
  }

  const rawView = params.get('view');
  const view = rawView !== null && rawView.trim().length > 0 ? rawView.trim() : undefined;

  const baseUrl = readUrlEnv('DOCS_INTERNAL_URL');
  if (baseUrl === null) return emptyGuides();
  const publicDocsBaseUrl = readUrlEnv('DOCS_PUBLIC_URL');

  const query = new URLSearchParams({ app: 'workspace', route });
  if (view !== undefined) query.set('view', view);

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/api/docs-guide?${query.toString()}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
  } catch {
    return emptyGuides();
  }

  if (!upstream.ok) {
    void upstream.body?.cancel().catch(() => undefined);
    return emptyGuides();
  }

  try {
    const data: unknown = await upstream.json();
    const rawGuides =
      typeof data === 'object' &&
      data !== null &&
      Array.isArray((data as { guides?: unknown }).guides)
        ? (data as { guides: unknown[] }).guides
        : [];
    const guides = rawGuides.map((guide) => rewriteGuideDocsUrl(guide, publicDocsBaseUrl));
    return jsonResponse({ guides });
  } catch {
    return emptyGuides();
  }
}
