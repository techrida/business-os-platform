import { sessionsWithTimes } from '@/lib/api-sessions';
import { meFailure, meSession } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `GET /api/me/sessions`: this person's live sessions, including this app's private session times. */
export async function GET(): Promise<Response> {
  const session = await meSession();
  if (session instanceof Response) return session;
  try {
    return jsonResponse(await sessionsWithTimes(session, 'workspace'));
  } catch (err) {
    return meFailure(err);
  }
}
