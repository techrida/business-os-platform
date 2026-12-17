import { CreateCustomerBodySchema } from '@bos/contracts';
import { createCustomer } from '@/components/p2/customers/api';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';
import { getGrants, hasGrant } from '@/lib/grants';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  try {
    if (!hasGrant(await getGrants(session), 'customer.write')) {
      return jsonResponse({ error: { message: 'You cannot create customers.' } }, 403);
    }
    const parsed = CreateCustomerBodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return jsonResponse({ error: { message: 'Check the customer details.' } }, 400);
    }
    const key = req.headers.get('idempotency-key');
    if (!key || !/^[\x21-\x7e]{1,200}$/.test(key)) {
      return jsonResponse({ error: { message: 'Missing or invalid request key.' } }, 400);
    }
    return jsonResponse(await createCustomer(session, parsed.data, key), 201);
  } catch (err) {
    return errorResponse(err);
  }
}
