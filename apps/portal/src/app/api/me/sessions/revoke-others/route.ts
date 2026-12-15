import { revokeMyOtherSessions } from '@/lib/api-sessions';
import { meFailure, meSession, readIdToken } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `POST /api/me/sessions/revoke-others`: end every other live session after a recent sign-in. */
export async function POST(req: Request): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  try {
    return jsonResponse(await revokeMyOtherSessions(session, await readIdToken(session)));
  } catch (err) {
    return meFailure(err);
  }
}
