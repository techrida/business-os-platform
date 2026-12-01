import { getHandover, saveHandover } from '@/lib/api-projects';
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
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  try {
    return jsonResponse(await getHandover(session, id));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  let body: Parameters<typeof saveHandover>[2];
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'Invalid JSON.' } }, 400);
  }
  try {
    return jsonResponse(await saveHandover(session, id, body));
  } catch (err) {
    return errorResponse(err);
  }
}
