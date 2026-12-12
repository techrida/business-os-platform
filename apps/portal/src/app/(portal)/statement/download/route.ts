// The portal statement download (P7 C26): streams the API's statement PDF for the caller's own company. The route
// carries no customer id (AC-4). Every refusal is one short plain-text sentence, which the form shows in a toast.
import { StatementQuerySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { getPortalStatementPdf } from '@/lib/api.billing';
import { routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A download is a page navigation, so a failure is plain text a person can read, not JSON. */
function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return plain('Sign in to download your statement.', 401);
  const params = new URL(req.url).searchParams;
  const period = StatementQuerySchema.safeParse({ from: params.get('from'), to: params.get('to') });
  if (!period.success) {
    return plain('Choose a period of at most one year, with From on or before To.', 400);
  }
  try {
    const bytes = await getPortalStatementPdf(session, period.data);
    return new Response(bytes.buffer as ArrayBuffer, {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="statement-${period.data.from}-${period.data.to}.pdf"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) return plain('Sign in to download your statement.', 401);
      if (err.status === 403 || err.status === 404) return plain('Statement not found.', 404);
      if (err.status === 503) {
        return plain('The statement cannot be made right now. Try again later.', 503);
      }
    }
    return plain('The statement could not be downloaded. Try again.', 502);
  }
}
