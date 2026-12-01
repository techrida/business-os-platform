import { listPortalProjectDocuments, sharePortalProjectDocument } from '@/lib/api-projects';
import { customerRoute, idempotencyKey, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(null, [id], 'Could not load documents. Please try again.', (session) =>
    listPortalProjectDocuments(session, id),
  );
}

export async function POST(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(req, [id], 'Could not save documents. Please try again.', async (session) =>
    sharePortalProjectDocument(session, id, await readBody(req), idempotencyKey(req)),
  );
}
