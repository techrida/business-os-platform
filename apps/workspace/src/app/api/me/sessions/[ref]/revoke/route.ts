import { revokeMySession } from '@/lib/api-sessions';
import { meFailure, meSession, noContent, readIdToken } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `POST /api/me/sessions/:ref/revoke`: end one of this person's other sessions. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ ref: string }> },
): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  const { ref } = await params;
  if (!/^[0-9a-f]{64}$/.test(ref)) {
    return jsonResponse({ error: { message: 'That is not a session.' } }, 400);
  }
  try {
    await revokeMySession(session, ref, await readIdToken(session));
    return noContent();
  } catch (err) {
    return meFailure(err);
  }
}
