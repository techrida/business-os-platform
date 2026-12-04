import { getSession } from '@/lib/session';
import { SessionUnavailableError } from '@/lib/session-unavailable';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'cache-control': 'no-store' };

/**
 * Whether this browser is still signed in, for the session watch every portal page runs (PROD-U40): 204 yes, 401 no
 * (signed out by an admin, or the session ended), 503 when the session store cannot tell. The read never slides the
 * session, so a tab left open does not keep it alive.
 */
export async function GET(): Promise<Response> {
  try {
    const session = await getSession({ slide: false });
    return new Response(null, { status: session ? 204 : 401, headers });
  } catch (err) {
    if (err instanceof SessionUnavailableError) return new Response(null, { status: 503, headers });
    throw err;
  }
}
