import { getProject } from '@/lib/api-projects';
import { errorResponse, jsonResponse, routeSession } from '@/lib/bff';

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
    return jsonResponse(await getProject(session, id));
  } catch (err) {
    return errorResponse(err);
  }
}
