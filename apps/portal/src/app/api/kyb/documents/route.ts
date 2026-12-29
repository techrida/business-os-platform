import { PortalKybDocTypeSchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';
import { uploadPortalKybDocument } from '@/lib/api-kyb';
import { getEnv } from '@/lib/env';
import { kybFileProblem } from '@/lib/kyb-upload';
import { getSession, type Session } from '@/lib/session';
import { SessionUnavailableError, SESSION_UNAVAILABLE_MESSAGE } from '@/lib/session-unavailable';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function reply(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export async function POST(req: Request): Promise<Response> {
  if (req.headers.get('origin') !== new URL(getEnv().PORTAL_PUBLIC_URL).origin) {
    return reply({ error: 'Forbidden' }, 403);
  }
  let session: Session | null;
  try {
    session = await getSession();
  } catch (err) {
    if (!(err instanceof SessionUnavailableError)) throw err;
    const response = reply({ error: SESSION_UNAVAILABLE_MESSAGE }, 503);
    response.headers.set('retry-after', '1');
    return response;
  }
  if (!session) return reply({ error: 'Sign in to upload a document.' }, 401);
  if (session.orgKind !== 'customer') return reply({ error: 'Forbidden' }, 403);
  if (!session.roles.includes('customer_admin')) {
    return reply({ error: 'Only a company administrator can upload KYB documents.' }, 403);
  }

  const docType = PortalKybDocTypeSchema.safeParse(new URL(req.url).searchParams.get('docType'));
  if (!docType.success) return reply({ error: 'Choose which document to upload.' }, 400);

  let filename = '';
  try {
    filename = decodeURIComponent(req.headers.get('x-file-name') ?? '');
  } catch {
    return reply({ error: 'The file name could not be read.' }, 400);
  }
  const mime = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const lengthHeader = req.headers.get('content-length');
  const size = lengthHeader === null || lengthHeader.trim() === '' ? NaN : Number(lengthHeader);
  if (!Number.isSafeInteger(size)) return reply({ error: 'The file size is missing.' }, 411);
  const problem = kybFileProblem({ name: filename, type: mime, size });
  if (problem !== null) return reply({ error: problem }, 422);
  if (req.body === null) return reply({ error: 'The file is empty.' }, 422);

  try {
    const uploaded = await uploadPortalKybDocument(session, docType.data, {
      filename,
      mime,
      size,
      body: req.body,
    });
    return reply(
      {
        documentId: uploaded.documentId,
        docType: uploaded.docType,
        filename: uploaded.filename,
        status: uploaded.status,
        caseStatus: uploaded.caseStatus,
        resetForReverification: uploaded.resetForReverification,
      },
      201,
    );
  } catch (err) {
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 401) return reply({ error: 'Sign in to upload a document.' }, 401);
    if (status === 403) {
      return reply({ error: 'Only a company administrator can upload KYB documents.' }, 403);
    }
    if (status === 413) return reply({ error: 'That file is too large.' }, 413);
    if (status === 415) {
      return reply({ error: 'That file type is not accepted. Use a PDF or a picture.' }, 415);
    }
    if (status === 409) {
      return reply(
        {
          error:
            'Your KYB documents cannot be changed right now. Reload the page to see where it stands.',
        },
        409,
      );
    }
    if (status >= 400 && status < 500) {
      return reply({ error: 'That file was not accepted. Try another file.' }, 422);
    }
    return reply({ error: 'We could not upload that file just now. Please try again.' }, 502);
  }
}
