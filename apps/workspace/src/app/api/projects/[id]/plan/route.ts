import { updateProjectPlan, markProjectPlanned } from '@/lib/api-projects';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  let body: Parameters<typeof updateProjectPlan>[2];
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'Invalid JSON.' } }, 400);
  }
  try {
    return jsonResponse(await updateProjectPlan(session, id, body));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  let body: Parameters<typeof markProjectPlanned>[2];
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'Invalid JSON.' } }, 400);
  }
  try {
    return jsonResponse(await markProjectPlanned(session, id, body));
  } catch (err) {
    return errorResponse(err);
  }
}
