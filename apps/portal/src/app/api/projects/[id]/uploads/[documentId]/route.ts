import { customerRoute } from '@/app/api/projects/_lib/route-helpers';
import { getPortalProjectUploadStatus } from '@/lib/api-projects';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; documentId: string }> };

export async function GET(_req: Request, ctx: Context) {
  const { id, documentId } = await ctx.params;
  return customerRoute(
    null,
    [id, documentId],
    'Could not check the file. Please try again.',
    (session) => getPortalProjectUploadStatus(session, id, documentId),
  );
}
