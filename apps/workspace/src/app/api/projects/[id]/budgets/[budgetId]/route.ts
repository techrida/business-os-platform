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
    const existing = await getProjectBudget(session, budgetId);
    if (existing.projectId !== id) {
      return jsonResponse({ error: { message: 'Budget not found for this project.' } }, 404);
    }
    return jsonResponse(existing);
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
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'Invalid JSON.' } }, 400);
  }
  try {
    const existing = await getProjectBudget(session, budgetId);
    if (existing.projectId !== id) {
      return jsonResponse({ error: { message: 'Budget not found for this project.' } }, 404);
    }
    return jsonResponse(await updateProjectBudget(session, budgetId, body));
  } catch (err) {
    return errorResponse(err);
  }
}
