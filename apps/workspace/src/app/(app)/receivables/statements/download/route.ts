// The staff statement download (P7 C26): streams the API's statement PDF so no token reaches the browser. Every
// refusal is one short plain-text sentence, which the page's DownloadButton shows as a toast.
import { StatementQuerySchema } from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';
import { failureOf } from '@/lib/api-kernel';
import { getCustomerStatementPdf } from '@/lib/api-receivables';
import { routeSession } from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';
import { plain } from '@/lib/signed-file-route';

export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return plain('Your session has ended. Sign in again.', 401);
  // Live grants (GET /v1/me), as the Statements tab is gated on, not the role defaults.
  if (!hasGrant(await getGrants(session), 'ar.read'))
    return plain('Your roles do not include receivables.', 403);
  const params = new URL(req.url).searchParams;
  const customer = params.get('customer') ?? '';
  const period = StatementQuerySchema.safeParse({ from: params.get('from'), to: params.get('to') });
  if (!isGuid(customer) || !period.success)
    return plain(
      'Choose a customer, and a period of at most one year with From on or before To.',
      400,
    );
  try {
    const bytes = await getCustomerStatementPdf(session, customer, period.data);
    return new Response(bytes.buffer as ArrayBuffer, {
      headers: {
        'content-type': 'application/pdf',
        'content-disposition': `attachment; filename="statement-${period.data.from}-${period.data.to}.pdf"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (err) {
    const f = failureOf(err);
    if (f.status === 403) return plain('Your roles do not include receivables.', 403);
    if (f.status === 404) return plain('Customer not found.', 404);
    if (f.status === 503)
      return plain('The statement cannot be made right now. Try again later.', 503);
    return plain('The statement could not be downloaded. Try again.', 502);
  }
}
