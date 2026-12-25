import { routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PROXY_TIMEOUT_MS = 10_000;

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
const SAFE_MEDIA_KEY = /^[a-zA-Z0-9][a-zA-Z0-9/_.-]*$/;
const SAFE_SEGMENT = /^[a-zA-Z0-9._-]+$/;
const SAFE_RANGE = /^bytes=\d*-\d*$/;

const ALLOWED_MEDIA_TYPES = new Set([
  'image/webp',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/svg+xml',
  'video/webm',
  'video/mp4',
]);

export function validateMediaPathSegments(segments: string[]): string | null {
  if (!Array.isArray(segments) || segments.length === 0) return null;

  const decodedSegments: string[] = [];
  for (const raw of segments) {
    if (typeof raw !== 'string' || raw.length === 0) return null;

    let segment: string;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      return null;
    }

    if (
      segment.length === 0 ||
      segment.startsWith('.') ||
      segment.includes('..') ||
      segment.includes('\\') ||
      segment.includes('\0') ||
      segment.includes('/') ||
      !SAFE_SEGMENT.test(segment)
    ) {
      return null;
    }
    decodedSegments.push(segment);
  }

  const key = decodedSegments.join('/');
  if (key.includes('..') || !SAFE_MEDIA_KEY.test(key)) return null;
  return key;
}

function readDocsBaseUrl(): string | null {
  const raw = process.env.DOCS_INTERNAL_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return raw.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function buildMediaHeaders(upstream: Response, contentType: string): Headers {
  const headers = new Headers();
  headers.set('content-type', contentType);
  headers.set('x-content-type-options', 'nosniff');
  if (contentType === 'image/svg+xml') {
    headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'");
  }
  for (const name of [
    'content-length',
    'content-range',
    'accept-ranges',
    'etag',
    'last-modified',
  ]) {
    const value = upstream.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set('cache-control', 'private, max-age=300');
  return headers;
}

interface RouteContext {
  params: Promise<{ path: string[] }>;
}

async function handleMediaRequest(
  request: Request,
  context: RouteContext,
  isHead: boolean,
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;

  const { path: segments } = await context.params;
  const key = validateMediaPathSegments(segments);
  if (key === null) {
    return jsonResponse({ error: { message: 'That media path is not valid.' } }, 400);
  }

  const baseUrl = readDocsBaseUrl();
  if (baseUrl === null) {
    return jsonResponse({ error: { message: 'That media file was not found.' } }, 404);
  }

  const encodedKey = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const rawRange = request.headers.get('range')?.trim();
  const safeRange = rawRange && SAFE_RANGE.test(rawRange) ? rawRange : null;

  const upstreamHeaders: Record<string, string> = {};
  if (safeRange !== null) upstreamHeaders.range = safeRange;

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/api/docs-media/${encodedKey}`, {
      method: isHead ? 'HEAD' : 'GET',
      headers: upstreamHeaders,
      cache: 'no-store',
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
  } catch {
    return jsonResponse({ error: { message: 'The tutorial media service did not respond.' } }, 502);
  }

  if (upstream.status === 404) {
    void upstream.body?.cancel().catch(() => undefined);
    return jsonResponse({ error: { message: 'That media file was not found.' } }, 404);
  }

  if (upstream.status === 416) {
    void upstream.body?.cancel().catch(() => undefined);
    const headers = new Headers({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    const contentRange = upstream.headers.get('content-range');
    if (contentRange !== null) headers.set('content-range', contentRange);
    return new Response(null, { status: 416, headers });
  }

  if (upstream.status !== 200 && upstream.status !== 206) {
    void upstream.body?.cancel().catch(() => undefined);
    return jsonResponse({ error: { message: 'The tutorial media service did not respond.' } }, 502);
  }

  const contentType =
    (upstream.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_MEDIA_TYPES.has(contentType)) {
    void upstream.body?.cancel().catch(() => undefined);
    return jsonResponse({ error: { message: 'That media type is not allowed.' } }, 502);
  }

  const headers = buildMediaHeaders(upstream, contentType);
  return new Response(isHead ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  return handleMediaRequest(request, context, false);
}

export async function HEAD(request: Request, context: RouteContext): Promise<Response> {
  return handleMediaRequest(request, context, true);
}
