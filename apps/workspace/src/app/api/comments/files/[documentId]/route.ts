import { COMMENT_DOCUMENT_OWNER_TYPE } from '@bos/contracts';

import { getDocument } from '@/components/p2/crm/verification-api';
import { ApiError } from '@/lib/api';
import { failureOf } from '@/lib/api-kernel';
import { routeSession } from '@/lib/bff';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (message: string, status: number): Response =>
  new Response(message, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
const NOT_AVAILABLE = 'This file is not available. It may still be scanning.';

/**
 * Sends the browser to the download route of the newest clean version of a comment's file. The
 * documents service decides who may read it; a file that is not a comment's, or not clean yet,
 * answers 404.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ documentId: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { documentId } = await params;
  if (!UUID.test(documentId)) return text('That is not a file id.', 400);

  let doc: Awaited<ReturnType<typeof getDocument>>;
  try {
    doc = await getDocument(session, documentId);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      return text(NOT_AVAILABLE, 404);
    }
    return text(failureOf(err).message, 502);
  }
  if (doc.ownerType !== COMMENT_DOCUMENT_OWNER_TYPE) return text(NOT_AVAILABLE, 404);

  const clean = doc.versions
    .filter((v) => v.status === 'clean')
    .reduce<(typeof doc.versions)[number] | undefined>(
      (newest, v) =>
        newest === undefined || Date.parse(v.createdAt) > Date.parse(newest.createdAt) ? v : newest,
      undefined,
    );
  if (clean === undefined) return text(NOT_AVAILABLE, 404);

  return new Response(null, {
    status: 303,
    headers: {
      location: `/api/documents/${encodeURIComponent(documentId)}/versions/${encodeURIComponent(clean.id)}/download`,
      'cache-control': 'no-store',
    },
  });
}
