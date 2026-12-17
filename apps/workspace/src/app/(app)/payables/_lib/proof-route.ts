import { UUID } from '@/components/p2/crm/action-helpers';
import { ApiError } from '@/lib/api';
import { dbBusyOf, forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

import { proofProblem } from '../../payments/new/proof-rules';

const reply = (message: string, status: number): Response =>
  jsonResponse({ error: { message } }, status);

export interface ProofUploadRouteOptions {
  ownerHeaderName: string;
  forbiddenMessage: string;
  invalidOwnerMessage: string;
  notFoundMessage: string;
  conflictMessage: string;
  upload: (
    session: Session,
    input: {
      ownerId: string;
      idempotencyKey: string;
      filename: string;
      mime: string;
      size: number;
      body: ReadableStream<Uint8Array>;
    },
  ) => Promise<string>;
}

export function createProofUploadRoute(
  opts: ProofUploadRouteOptions,
): (req: Request) => Promise<Response> {
  return async function POST(req: Request): Promise<Response> {
    if (!isSameOrigin(req)) return forbiddenOrigin();
    const session = await routeSession();
    if (session instanceof Response) return session;
    if (!(await getPermissionCheck(session))('payables.payout.record')) {
      return reply(opts.forbiddenMessage, 403);
    }

    const ownerId = req.headers.get(opts.ownerHeaderName) ?? '';
    if (!UUID.test(ownerId)) {
      return reply(opts.invalidOwnerMessage, 400);
    }
    const idempotencyKey = req.headers.get('idempotency-key') ?? '';
    if (!UUID.test(idempotencyKey)) {
      return reply('Reload the page before adding proof.', 400);
    }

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
        ownerId,
        idempotencyKey,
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
  };
}
