import { getPortalKyb } from '@/lib/api-kyb';
import { customerRoute } from '@/app/api/projects/_lib/route-helpers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return customerRoute(
    null,
    [],
    'Could not load your KYB details. Please try again.',
    (session) => getPortalKyb(session),
    true,
  );
}
