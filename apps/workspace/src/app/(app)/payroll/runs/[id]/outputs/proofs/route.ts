import { randomUUID } from 'node:crypto';

import { ApiError, apiFetch } from '@/lib/api';
import { createSalaryProofFile, linkSalaryProof } from '@/lib/api-payroll-outputs';
import { dbBusyOf, forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { proofProblem } from '../../../../../payments/new/proof-rules';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPLOAD_PATH =
  /^\/v1\/payroll\/runs\/[0-9a-f-]{36}\/payout-proof-files\/[0-9a-f-]{36}\/versions\/[0-9a-f-]{36}\/content$/i;

const reply = (message: string, status: number): Response =>
  jsonResponse({ error: { message } }, status);

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  const can = await getPermissionCheck(session);
  if (!can('payables.payout.record') || !can('payroll.payout.read')) {
    return reply('Your roles do not include salary payments.', 403);
  }

  const { id: runId } = await context.params;
  if (!UUID.test(runId)) {
    return reply('Open the payroll outputs page again before adding proof.', 400);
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
    const started = await createSalaryProofFile(session, runId, {
      filename,
      declaredMime: mime,
      sizeBytes: size,
    });
    if (!UPLOAD_PATH.test(started.uploadPath)) {
      return reply('We could not upload that file just now. Please try again.', 502);
    }
    const upload = await apiFetch(session, started.uploadPath, {
      method: 'PUT',
      headers: { 'content-type': mime, 'content-length': String(size) },
      body: req.body,
      duplex: 'half',
    } as RequestInit);
    if (!upload.ok) {
      throw new ApiError(502, 'PUT salary proof content failed', await readBody(upload));
    }
    const outputs = await linkSalaryProof(
      session,
      runId,
      { documentId: started.documentId },
      randomUUID(),
    );
    return jsonResponse({
      documentId: started.documentId,
      filename,
      recordedCount: outputs.recordedCount,
      withoutProofCount: outputs.withoutProofCount,
    });
  } catch (err) {
    const busy = dbBusyOf(err);
    if (busy !== null) {
      const response = reply('Busy, please try again.', 503);
      response.headers.set('retry-after', String(busy.retryAfterSeconds));
      return response;
    }
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 401) return reply('Sign in again to upload proof of payment.', 401);
    if (status === 403) return reply('Your roles do not include salary payments.', 403);
    if (status === 404) return reply('We could not find that run. Reload the page.', 404);
    if (status === 409) return reply('This run changed. Reload the page.', 409);
    if (status === 413) return reply('That file is too large.', 413);
    if (status === 415)
      return reply('That file type is not accepted. Use a PDF or a picture.', 415);
    if (status >= 400 && status < 500) {
      return reply('That file was not accepted. Try another file.', 422);
    }
    return reply('We could not upload that file just now. Please try again.', 502);
  }
}
