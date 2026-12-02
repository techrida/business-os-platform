import { listPortalCompanyUsers, invitePortalCompanyUser } from '@/lib/api-projects';
import { customerRoute, idempotencyKey, readBody } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return customerRoute(
    null,
    [],
    'Could not load company users. Please try again.',
    (session) => listPortalCompanyUsers(session),
    true,
  );
}

export async function POST(req: Request) {
  return customerRoute(
    req,
    [],
    'Could not save company users. Please try again.',
    async (session) => invitePortalCompanyUser(session, await readBody(req), idempotencyKey(req)),
    true,
  );
}
