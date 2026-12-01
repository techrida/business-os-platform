import { listProjects, createManualProject } from '@/lib/api-projects';
import {
  errorResponse,
  forbiddenOrigin,
  isSameOrigin,
  jsonResponse,
  routeSession,
} from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  try {
    return jsonResponse(
      await listProjects(session, Object.fromEntries(new URL(req.url).searchParams)),
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  let body: Parameters<typeof createManualProject>[1];
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: { message: 'Invalid JSON.' } }, 400);
  }
  try {
    return jsonResponse(
      await createManualProject(session, body, req.headers.get('idempotency-key') ?? ''),
    );
  } catch (err) {
    return errorResponse(err);
  }
}
