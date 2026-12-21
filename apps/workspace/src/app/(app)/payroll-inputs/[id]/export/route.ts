import { peopleId } from '@bos/contracts';

import { getPayrollRegister } from '@/lib/api-payroll-inputs';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { registerCsv, registerCsvName } from '../../_lib/register-csv';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'payroll_input.read')) {
    return jsonResponse({ error: { message: 'Your roles do not include payroll inputs.' } }, 403);
  }
  const { id } = await params;
  if (!peopleId.safeParse(id).success) {
    return jsonResponse({ error: { message: 'Payroll register not found.' } }, 404);
  }
  try {
    const register = await getPayrollRegister(session, id);
    return new Response(registerCsv(register), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${registerCsvName(register)}"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
