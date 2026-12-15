import { listMySignIns } from '@/lib/api-sessions';
import { meFailure, meSession } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `GET /api/me/sign-ins`: this person's recent sign-in history. */
export async function GET(): Promise<Response> {
  const session = await meSession();
  if (session instanceof Response) return session;
  try {
    return jsonResponse(await listMySignIns(session));
  } catch (err) {
    return meFailure(err);
  }
}
