// The shell's live badge stream (X-C17): passes the API's event stream through. Reads the session without sliding it,
// so an open tab does not keep a session alive. The token never leaves the server.
import { apiFetch } from '@/lib/api';
import { jsonResponse, routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UNAVAILABLE = { error: { message: 'Live updates are unavailable.' } };

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession({ slide: false });
  if (session instanceof Response) return session;

  let upstream: Response;
  try {
    // The tab's own signal: when it closes, the API request is cancelled and the API drops the subscriber.
    upstream = await apiFetch(session, '/v1/notifications/stream', {
      signal: req.signal,
      headers: { accept: 'text/event-stream' },
    });
  } catch {
    return jsonResponse(UNAVAILABLE, 502);
  }
  if (upstream.status === 401) {
    return jsonResponse({ error: { message: 'Sign in to continue.' } }, 401);
  }
  if (!upstream.ok || upstream.body === null) return jsonResponse(UNAVAILABLE, 502);

  return new Response(upstream.body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      // no-transform: the compressor skips the response, since compression would buffer the events.
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}
