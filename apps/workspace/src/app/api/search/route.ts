import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { searchRecords } from '@/lib/api-search';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The header search box's request: under 2 characters answers no groups without calling the API. */
export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const sp = new URL(req.url).searchParams;
  const q = (sp.get('q') ?? '').trim().slice(0, 100);
  const types = sp.get('types')?.split(',') ?? undefined;
  if (q.length < 2) return jsonResponse({ q, groups: [] });
  try {
    return jsonResponse(await searchRecords(session, q, types));
  } catch (err) {
    return errorResponse(err);
  }
}
