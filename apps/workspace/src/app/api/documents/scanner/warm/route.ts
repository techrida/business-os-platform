// Starts the virus scanner when an upload screen opens (X-C11). Best effort: always 204 once the caller is signed in.
import { apiFetch } from '@/lib/api';
import { forbiddenOrigin, isSameOrigin, routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  // A warm-up is not activity: it must not keep a session alive.
  const session = await routeSession({ slide: false });
  if (session instanceof Response) return session;
  try {
    await apiFetch(session, '/v1/documents/scanner/warm', { method: 'POST' });
  } catch {
    // A warm-up that fails changes nothing for the person.
  }
  return new Response(null, { status: 204 });
}
