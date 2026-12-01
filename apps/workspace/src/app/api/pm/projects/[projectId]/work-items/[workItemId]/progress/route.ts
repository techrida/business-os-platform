import { PmWorkItemProgressBodySchema } from '@bos/contracts';
import { progressWorkItem } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; workItemId: string }> };

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, workItemId }) =>
    progressWorkItem(
      session,
      projectId,
      workItemId,
      await parseBody(req, PmWorkItemProgressBodySchema),
    ),
  );
}
