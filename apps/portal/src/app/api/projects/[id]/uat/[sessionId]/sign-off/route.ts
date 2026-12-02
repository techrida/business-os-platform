import { signOffPortalUatSession } from '@/lib/api-projects';
import { customerRoute, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; sessionId: string }> };

export async function POST(req: Request, ctx: Context) {
  const { id, sessionId } = await ctx.params;
  return customerRoute(
    req,
    [id, sessionId],
    'Could not save the sign-off. Please try again.',
    async (session) => signOffPortalUatSession(session, id, sessionId, await readBody(req)),
  );
}
