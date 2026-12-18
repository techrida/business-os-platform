import type { Permission } from '@bos/contracts';

import { proofProblem } from '@/app/(app)/payments/new/proof-rules';
import { ApiError } from '@/lib/api';
import { dbBusyOf, forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

const reply = (message: string, status: number): Response =>
  jsonResponse({ error: { message } }, status);

export type OwnerParseResult<T> =
  { ok: true; value: T } | { ok: false; message: string; status: number };

export interface HandleProofUploadRouteOptions<T> {
  permission: Permission;
  forbiddenMessage: string;
  notFoundMessage: string;
  conflictMessage: string;
  parseOwner: (req: Request) => OwnerParseResult<T>;
  upload: (
    session: Session,
    input: {
      owner: T;
      filename: string;
      mime: string;
      size: number;
      body: ReadableStream<Uint8Array>;
    },
  ) => Promise<string>;
}

export async function handleProofUploadRoute<T>(
  req: Request,
  opts: HandleProofUploadRouteOptions<T>,
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))(opts.permission)) {
    return reply(opts.forbiddenMessage, 403);
  }

  const parsedOwner = opts.parseOwner(req);
  if (!parsedOwner.ok) return reply(parsedOwner.message, parsedOwner.status);

  let filename = '';
  try {
    filename = decodeURIComponent(req.headers.get('x-file-name') ?? '');
  } catch {
    return reply('The file name could not be read.', 400);
  }
  const mime = (req.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const lengthHeader = req.headers.get('content-length');
  if (lengthHeader === null || !/^\d{1,12}$/.test(lengthHeader)) {
    return reply('The file size is missing.', 411);
  }
  const size = Number(lengthHeader);
  const problem = proofProblem({ name: filename, type: mime, size });
  if (problem !== null) return reply(problem, 422);
  if (req.body === null) return reply('The file is empty.', 422);

  try {
    const documentId = await opts.upload(session, {
      owner: parsedOwner.value,
      filename,
      mime,
      size,
      body: req.body,
    });
    return jsonResponse({ documentId, filename }, 200);
  } catch (err) {
    const busy = dbBusyOf(err);
    if (busy !== null) {
      const res = reply('Busy, please try again.', 503);
      res.headers.set('retry-after', String(busy.retryAfterSeconds));
      return res;
    }
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 401) return reply('Sign in again to upload proof of payment.', 401);
    if (status === 403) return reply(opts.forbiddenMessage, 403);
    if (status === 404) return reply(opts.notFoundMessage, 404);
    if (status === 409) return reply(opts.conflictMessage, 409);
    if (status === 413) return reply('That file is too large.', 413);
    if (status === 415) {
      return reply('That file type is not accepted. Use a PDF or a picture.', 415);
    }
    if (status >= 400 && status < 500) {
      return reply('That file was not accepted. Try another file.', 422);
    }
    return reply('We could not upload that file just now. Please try again.', 502);
  }
}
