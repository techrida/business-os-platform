import type { StatementDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import type { z } from 'zod';

import { listFiscalYears } from '@/lib/api-gl-periods';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { csvDocument, csvResponse } from '@/lib/csv';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { resolvePeriod, statementCsv } from './statement-links';

export async function requireStatementSession(): Promise<Session | Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('gl.report.read'))
    return jsonResponse({ error: { message: 'Your roles do not include the statements.' } }, 403);
  return session;
}

export async function handlePeriodStatementExport<T extends { from: string; to: string }>(
  req: Request,
  opts: {
    schema: z.ZodType<T>;
    includeProjectId?: boolean;
    invalidMessage: string;
    fetch: (session: Session, body: T) => Promise<StatementDto>;
    title: string;
    filenamePrefix: string;
  },
): Promise<Response> {
  const session = await requireStatementSession();
  if (session instanceof Response) return session;

  const params = new URL(req.url).searchParams;
  const years = await listFiscalYears(session);
  const today = kathmanduDateString(new Date());
  const period = resolvePeriod(params.get('period') ?? undefined, years, today);
  const compareValue = params.get('compare');
  const comparison = compareValue ? resolvePeriod(compareValue, years, today) : null;
  const rawProjectId = opts.includeProjectId ? params.get('projectId') || undefined : undefined;
  const parsed = opts.schema.safeParse({
    from: period.from,
    to: period.to,
    ...(comparison ? { compareFrom: comparison.from, compareTo: comparison.to } : {}),
    ...(rawProjectId ? { projectId: rawProjectId } : {}),
  });
  if (!parsed.success) return jsonResponse({ error: { message: opts.invalidMessage } }, 400);

  try {
    const dto = await opts.fetch(session, parsed.data);
    return csvResponse(
      csvDocument(statementCsv(dto, opts.title)),
      `${opts.filenamePrefix}-${parsed.data.from}-${parsed.data.to}.csv`,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
