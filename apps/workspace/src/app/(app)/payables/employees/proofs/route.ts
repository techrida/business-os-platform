import { ApiError } from '@/lib/api';
import { dbBusyOf, forbiddenOrigin, isSameOrigin, jsonResponse, routeSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { proofProblem } from '../../../payments/new/proof-rules';
import { uploadEmployeePayoutProof } from '../_lib/proof-upload';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reply = (message: string, status: number): Response =>
  jsonResponse({ error: { message } }, status);

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await routeSession();
  if (session instanceof Response) return session;
  if (!(await getPermissionCheck(session))('payables.payout.record')) {
    return reply('Your roles do not include employee payments.', 403);
  }

  const employeeId = req.headers.get('x-employee-id') ?? '';
  if (!UUID.test(employeeId)) {
    return reply('Open the employee payables page again before adding proof.', 400);
  }
  const idempotencyKey = req.headers.get('idempotency-key') ?? '';
  if (!UUID.test(idempotencyKey)) return reply('Reload the page before adding proof.', 400);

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
    const documentId = await uploadEmployeePayoutProof(session, {
      employeeId,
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
      const response = reply('Busy, please try again.', 503);
      response.headers.set('retry-after', String(busy.retryAfterSeconds));
      return response;
    }
    const status = err instanceof ApiError ? err.status : 0;
    if (status === 401) return reply('Sign in again to upload proof of payment.', 401);
    if (status === 403) return reply('Your roles do not include employee payments.', 403);
    if (status === 404) return reply('We could not find that employee. Reload the page.', 404);
    if (status === 409) return reply('Nothing is waiting for payment for this employee.', 409);
    if (status === 413) return reply('That file is too large.', 413);
    if (status === 415)
      return reply('That file type is not accepted. Use a PDF or a picture.', 415);
    if (status >= 400 && status < 500) {
      return reply('That file was not accepted. Try another file.', 422);
    }
    return reply('We could not upload that file just now. Please try again.', 502);
  }
}
