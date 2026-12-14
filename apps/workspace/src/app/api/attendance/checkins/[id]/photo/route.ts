export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

export async function POST(_req: Request, _context: Params): Promise<Response> {
  throw new Error('not implemented');
}
