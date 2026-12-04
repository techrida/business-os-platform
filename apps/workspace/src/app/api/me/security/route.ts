import { getMySecurity, meFailure, meSession } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `GET /api/me/security`: the signed-in person's sign-in methods and what their organisation allows. */
export async function GET(): Promise<Response> {
  const session = await meSession();
  if (session instanceof Response) return session;
  try {
    return jsonResponse(await getMySecurity(session));
  } catch (err) {
    return meFailure(err);
  }
}
