import { customerRoute } from '@/app/api/projects/_lib/route-helpers';
import { getPortalEvidenceUploadStatus } from '@/lib/api-evidence';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; documentId: string }> };

/** The scan state of an evidence file the customer uploaded (C28): the form waits until it is clean. */
export async function GET(_req: Request, ctx: Context) {
  const { id, documentId } = await ctx.params;
  return customerRoute(
    null,
    [id, documentId],
    'Could not check the file. Please try again.',
    (session) => getPortalEvidenceUploadStatus(session, id, documentId),
  );
}
