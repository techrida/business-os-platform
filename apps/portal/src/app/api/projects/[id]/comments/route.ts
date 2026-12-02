import { listPortalProjectComments, postPortalProjectComment } from '@/lib/api-projects';
import { customerRoute, idempotencyKey, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(null, [id], 'Could not load comments. Please try again.', (session) =>
    listPortalProjectComments(session, id),
  );
}

export async function POST(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(req, [id], 'Could not save comments. Please try again.', async (session) =>
    postPortalProjectComment(session, id, await readBody(req), idempotencyKey(req)),
  );
}
