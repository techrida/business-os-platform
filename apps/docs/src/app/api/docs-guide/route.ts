import { NextResponse } from 'next/server';
import { listDocs } from '@/lib/docs-store';
import { matchGuidesForRoute } from '@/lib/docs-route-match';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function badRequest(message: string): NextResponse {
  return NextResponse.json({ error: message }, { status: 400, headers: NO_STORE });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const app = params.get('app');
  const route = params.get('route');

  if (app !== 'workspace' && app !== 'portal') {
    return badRequest('app must be "workspace" or "portal"');
  }
  if (route === null || route.trim().length === 0 || !route.startsWith('/')) {
    return badRequest('route must be a path starting with "/"');
  }

  const rawView = params.get('view');
  const view = rawView !== null && rawView.trim().length > 0 ? rawView.trim() : undefined;

  const docs = await listDocs({ includeDrafts: false });
  const guides = matchGuidesForRoute(docs, { app, route, ...(view !== undefined ? { view } : {}) });

  return NextResponse.json({ app, route, guides }, { headers: NO_STORE });
}
