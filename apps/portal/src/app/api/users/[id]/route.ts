import { updatePortalCompanyUser } from '@/lib/api-projects';
import { customerRoute, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

export async function PATCH(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(
    req,
    [id],
    'Could not save the user changes. Please try again.',
    async (session) => updatePortalCompanyUser(session, id, await readBody(req)),
    true,
  );
}
