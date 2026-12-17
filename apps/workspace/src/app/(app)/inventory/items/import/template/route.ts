import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { STOCK_IMPORT_TEMPLATES } from '../_lib/import-view';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const kind = new URL(req.url).searchParams.get('kind');
  if (kind !== 'items' && kind !== 'opening_stock') {
    return jsonResponse({ error: { message: 'There is no import of that kind.' } }, 404);
  }

  try {
    const can = await getPermissionCheck(session);
    const allowed = kind === 'items' ? can('catalogue.write') : can('inventory.adjustment.request');
    if (!allowed) {
      return jsonResponse(
        { error: { message: 'Your roles do not include importing this data.' } },
        403,
      );
    }
  } catch (error) {
    return errorResponse(error);
  }

  const template = STOCK_IMPORT_TEMPLATES[kind];
  return new Response(template.csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${template.fileName}"`,
      'x-content-type-options': 'nosniff',
    },
  });
}
