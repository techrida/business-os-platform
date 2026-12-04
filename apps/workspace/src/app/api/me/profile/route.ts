import { getMyProfile, meFailure, meSession } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `GET /api/me/profile`: the signed-in person's own profile for the profile dialog. */
export async function GET(): Promise<Response> {
  const session = await meSession();
  if (session instanceof Response) return session;
  try {
    return jsonResponse(await getMyProfile(session));
  } catch (err) {
    return meFailure(err);
  }
}
