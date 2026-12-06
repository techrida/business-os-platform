import type { TdsRegister } from '@bos/contracts';
import { z } from 'zod';

import { getTdsRegister } from '@/lib/api-tax';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

import { tdsCsv } from '../_lib/tds-csv';

export const dynamic = 'force-dynamic';

const PeriodSchema = z
  .strictObject({ from: z.iso.date(), to: z.iso.date() })
  .refine((p) => p.from <= p.to);

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  // Live grants (GET /v1/me), as the registers page is gated on, not the role defaults.
  if (!hasGrant(await getGrants(session), 'tax.register.read'))
    return jsonResponse(
      { error: { message: 'Your roles do not include the TDS registers.' } },
      403,
    );
  const params = new URL(req.url).searchParams;
  const register: TdsRegister = params.get('register') === 'withheld' ? 'withheld' : 'deducted';
  const period = PeriodSchema.safeParse({ from: params.get('from'), to: params.get('to') });
  if (!period.success)
    return jsonResponse(
      {
        error: { message: 'Choose valid start and end dates, with the end on or after the start.' },
      },
      400,
    );
  const { from, to } = period.data;
  try {
    const dto = await getTdsRegister(session, register, { from, to, export: '1' });
    return new Response(tdsCsv(register, dto), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="tds-${register}-${from}-${to}.csv"`,
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
