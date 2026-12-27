import { buildRootLlmsTxt, resolveDocsOrigin } from '@/components/mcp/llms-content';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request: Request): Response {
  const origin = resolveDocsOrigin(request);
  return new Response(buildRootLlmsTxt(origin), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}
