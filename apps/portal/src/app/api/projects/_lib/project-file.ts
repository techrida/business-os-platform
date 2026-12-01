import { openSignedFile } from '@/lib/api';
import { getPortalProjectDocumentLink, isUuid } from '@/lib/api-projects';
import { handleSignedFile } from '@/lib/signed-file-route';

const previewTypes = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export type ProjectFileContext = { params: Promise<{ id: string; documentId: string }> };

export async function projectFile(
  ctx: ProjectFileContext,
  mode: 'preview' | 'download',
): Promise<Response> {
  const { id, documentId } = await ctx.params;
  // The download handler opens the single-use link once and returns only safe file headers.
  const file = await handleSignedFile({
    mode: 'download',
    orgKind: 'customer',
    notFound: 'Document not found.',
    signIn: 'Sign in to open this document.',
    isId: () => isUuid(id) && isUuid(documentId),
    params: Promise.resolve({ id: documentId }),
    getLink: (session) => getPortalProjectDocumentLink(session, id, documentId),
    openFile: openSignedFile,
  });
  if (!file.ok) return file;
  const disposition = file.headers.get('content-disposition') ?? '';
  const parameters = disposition.match(/^\s*[\w-]+(\s*;.*)$/)?.[1] ?? '';
  if (mode === 'download') {
    file.headers.set('content-disposition', 'attachment' + parameters);
    return file;
  }
  const mime = file.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (!mime || !previewTypes.has(mime)) {
    await file.body?.cancel();
    return new Response('This document cannot be previewed.', {
      status: 415,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  file.headers.set('content-type', mime);
  file.headers.set('content-disposition', 'inline' + parameters);
  return file;
}
