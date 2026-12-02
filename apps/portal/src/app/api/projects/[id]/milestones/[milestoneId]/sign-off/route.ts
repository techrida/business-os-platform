import { signOffPortalMilestone } from '@/lib/api-projects';
import { customerRoute, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; milestoneId: string }> };

export async function POST(req: Request, ctx: Context) {
  const { id, milestoneId } = await ctx.params;
  return customerRoute(
    req,
    [id, milestoneId],
    'Could not save the milestone sign-off. Please try again.',
    async (session) => signOffPortalMilestone(session, id, milestoneId, await readBody(req)),
  );
}
