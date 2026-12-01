import { addPortalUatObservation, getPortalUatSession } from '@/lib/api-projects';
import { customerRoute, idempotencyKey, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; sessionId: string }> };

export async function POST(req: Request, ctx: Context) {
  const { id, sessionId } = await ctx.params;
  return customerRoute(
    req,
    [id, sessionId],
    'Could not save the observation. Please try again.',
    async (session) => {
      await addPortalUatObservation(
        session,
        id,
        sessionId,
        await readBody(req),
        idempotencyKey(req),
      );
      try {
        return await getPortalUatSession(session, id, sessionId);
      } catch {
        return { saved: true, session: null };
      }
    },
  );
}
