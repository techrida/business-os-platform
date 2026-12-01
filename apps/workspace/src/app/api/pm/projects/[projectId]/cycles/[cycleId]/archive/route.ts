import { ArchivePmCycleBodySchema, archivePmCycle } from '@/lib/api-pm';
import { pmRoute, parseBody } from '@/app/api/pm/_shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ projectId: string; cycleId: string }> };

export function POST(req: Request, { params }: Params) {
  return pmRoute(req, params, 200, async (session, { projectId, cycleId }) =>
    archivePmCycle(session, projectId, cycleId, await parseBody(req, ArchivePmCycleBodySchema)),
  );
}
