import { getPortalContractLink } from '@/lib/api.contracts';
import { openSignedFile } from '@/lib/api';
import { handleSignedFile } from '@/lib/signed-file-route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handleSignedFile({
    mode: 'download',
    orgKind: 'customer',
    notFound: 'Contract not found.',
    signIn: 'Sign in to download this contract.',
    isId: (id) => UUID.test(id),
    params,
    getLink: getPortalContractLink,
    openFile: openSignedFile,
  });
}
