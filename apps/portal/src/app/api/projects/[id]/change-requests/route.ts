import { listPortalChangeRequests, submitPortalChangeRequest } from '@/lib/api-projects';
import { customerRoute, idempotencyKey, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(null, [id], 'Could not load change requests. Please try again.', (session) =>
    listPortalChangeRequests(session, id),
  );
}

export async function POST(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(
    req,
    [id],
    'Could not save change requests. Please try again.',
    async (session) =>
      submitPortalChangeRequest(session, id, await readBody(req), idempotencyKey(req)),
  );
}
