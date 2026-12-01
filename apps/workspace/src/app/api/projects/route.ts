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
  const sp = new URL(req.url).searchParams;
  const statuses = sp.getAll('status');
  const query = {
    ...Object.fromEntries(sp),
    ...(statuses.length > 1 ? { status: statuses } : {}),
  };
  try {
    return jsonResponse(await listProjects(session, query));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!session.roles.some((r) => r === 'founder' || r === 'management' || r === 'pmo')) {
    return jsonResponse(
      { error: { message: 'Only Founder, Management, or PMO can create a project manually.' } },
      403,
    );
  }
  let body: unknown;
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
