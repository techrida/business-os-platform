import { UpdateMyNameSchema } from '@bos/contracts';

import { meFailure, meSession, readJson, updateMyName } from '@/lib/api-me';
import { jsonResponse } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `PUT /api/me/profile/name`: change one's own first and last name. Answers the new profile. */
export async function PUT(req: Request): Promise<Response> {
  const session = await meSession(req);
  if (session instanceof Response) return session;
  const body = await readJson(req, UpdateMyNameSchema);
  if (body instanceof Response) return body;
  try {
    return jsonResponse(await updateMyName(session, body));
  } catch (err) {
    return meFailure(err);
  }
}
