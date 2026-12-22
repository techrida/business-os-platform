// Liveness only: proves the Node process is up and can serve a request. It must not read the content directory,
// the media store or anything else, or a content problem would restart a healthy container.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
