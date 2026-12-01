import { p5Id } from '@bos/contracts';

import { submitProjectBudget } from '@/lib/api-projects';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; budgetId: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id, budgetId } = await params;
  if (!p5Id.safeParse(id).success) {
    return jsonResponse({ error: { message: 'Invalid project id.' } }, 400);
  }
  let body: Parameters<typeof submitProjectBudget>[2];
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'Invalid JSON.' } }, 400);
  }
  try {
    return jsonResponse(
      await submitProjectBudget(session, budgetId, body, req.headers.get('idempotency-key') ?? ''),
    );
  } catch (err) {
    return errorResponse(err);
  }
}
