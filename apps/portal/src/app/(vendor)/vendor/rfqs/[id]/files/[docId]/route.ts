import { openVendorFile } from '@/lib/api.vendor';
import { getVendorRfqFileLink } from '@/lib/api.vendor-rfq-files';
import { handleSignedFile } from '@/lib/signed-file-route';

import { isUuid } from '../../../../load';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Download one file the buyer shared on an RFQ. A bad id, a 403 and a 404 all answer "File not found.". */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; docId: string }> },
): Promise<Response> {
  const { id, docId } = await params;
  return handleSignedFile({
    mode: 'download',
    orgKind: 'vendor',
    notFound: 'File not found.',
    signIn: 'Sign in to download this file.',
    isId: (d) => isUuid(id) && isUuid(d),
    params: Promise.resolve({ id: docId }),
    getLink: (session, d) => getVendorRfqFileLink(session, id, d),
    openFile: openVendorFile,
  });
}
