import { contractFileResponse } from '../../document/contract-file';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; vid: string }> },
): Promise<Response> {
  const { id, vid } = await params;
  return contractFileResponse(id, vid, 'preview', 'signed-copy');
}
