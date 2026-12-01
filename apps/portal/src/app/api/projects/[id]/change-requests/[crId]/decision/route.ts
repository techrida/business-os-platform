import { decidePortalChangeRequest } from '@/lib/api-projects';
import { customerRoute, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; crId: string }> };

export async function POST(req: Request, ctx: Context) {
  const { id, crId } = await ctx.params;
  return customerRoute(
    req,
    [id, crId],
    'Could not save the change request decision. Please try again.',
    async (session) => decidePortalChangeRequest(session, id, crId, await readBody(req)),
  );
}
