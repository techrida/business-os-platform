import { p5Id } from '@bos/contracts';

import { getProjectBudget, updateProjectBudget } from '@/lib/api-projects';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; budgetId: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id, budgetId } = await params;
  if (!p5Id.safeParse(id).success) {
    return jsonResponse({ error: { message: 'Invalid project id.' } }, 400);
  }
  try {
    return jsonResponse(await getProjectBudget(session, budgetId));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(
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
  let body: Parameters<typeof updateProjectBudget>[2];
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'Invalid JSON.' } }, 400);
  }
  try {
    return jsonResponse(await updateProjectBudget(session, budgetId, body));
  } catch (err) {
    return errorResponse(err);
  }
}
