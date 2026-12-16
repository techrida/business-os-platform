import { getTaxReturn } from '@/lib/api-tax-returns';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { vatReturnCsv } from '../../_lib/vat-return-csv';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ periodId: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!hasGrant(await getGrants(session), 'tax.register.read')) {
    return jsonResponse({ error: { message: 'Your roles do not include the VAT return.' } }, 403);
  }
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (id.trim() === '') {
    return jsonResponse({ error: { message: 'Choose a return to export.' } }, 400);
  }
  const { periodId } = await context.params;
  try {
    const dto = await getTaxReturn(session, id, { export: '1' });
    if (dto.fiscalPeriodId !== periodId) {
      return jsonResponse({ error: { message: 'Tax return not found' } }, 404);
    }
    const filename = `vat-return-${dto.periodName.replace(/\s+/g, '-')}-r${dto.revision}.csv`;
    return new Response(vatReturnCsv(dto), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${filename}"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
