import 'server-only';

import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

export function createSupplyReportExportHandler<TName extends string, TQuery>(config: {
  permission: string;
  deniedMessage: string;
  resolveReport: (name: string) => { name: TName } | undefined;
  singleParams: readonly string[];
  multiParams: readonly string[];
  parseQuery: (
    raw: Record<string, string | string[]>,
  ) => { success: true; data: TQuery } | { success: false };
  exportCsv: (session: Session, name: TName, query: TQuery) => Promise<string>;
}) {
  return async function GET(
    req: Request,
    { params }: { params: Promise<{ name: string }> },
  ): Promise<Response> {
    const session = await routeSession();
    if (session instanceof Response) return session;
    const meta = config.resolveReport((await params).name);
    if (meta === undefined) return jsonResponse({ error: { message: 'Unknown report.' } }, 404);
    if (!(await getPermissionCheck(session))(config.permission)) {
      return jsonResponse({ error: { message: config.deniedMessage } }, 403);
    }

    const search = new URL(req.url).searchParams;
    const raw: Record<string, string | string[]> = {};
    for (const key of config.singleParams) {
      const value = search.get(key);
      if (value !== null && value !== '') raw[key] = value;
    }
    for (const key of config.multiParams) {
      const values = search.getAll(key).filter((value) => value !== '');
      if (values.length > 0) raw[key] = values;
    }
    const query = config.parseQuery(raw);
    if (!query.success) return jsonResponse({ error: { message: 'Choose valid filters.' } }, 400);

    try {
      const body = await config.exportCsv(session, meta.name, query.data);
      return new Response(body, {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'cache-control': 'no-store',
          'content-disposition': `attachment; filename="${meta.name}.csv"`,
          'x-content-type-options': 'nosniff',
        },
      });
    } catch (err) {
      return errorResponse(err);
    }
  };
}
