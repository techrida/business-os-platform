import { cancelPortalCompanyUserInvite } from '@/lib/api-projects';
import { customerRoute } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

export async function POST(req: Request, ctx: Context) {
  const { id } = await ctx.params;
  return customerRoute(
    req,
    [id],
    'Could not cancel the invitation. Please try again.',
    async (session) => {
      await cancelPortalCompanyUserInvite(session, id);
      return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
    },
    true,
  );
}
