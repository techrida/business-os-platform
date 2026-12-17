import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/api';
import { errorResponse, isStepUpRequired, jsonResponse, routeSession } from '@/lib/bff';
import { peekSession } from '@/lib/session';
import { stepUpLoginUrl } from '@/lib/step-up';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const payslipId = z.uuid();

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await routeSession();
  if (session instanceof Response) return session;
  const { id } = await params;
  if (!payslipId.safeParse(id).success) {
    return jsonResponse({ error: { message: 'That is not a payslip id.' } }, 400);
  }

  let idToken: string | undefined;
  try {
    idToken = (await peekSession(session.id))?.idToken;
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'payslip.id_token_read_failed',
        error: err instanceof Error ? err.name : 'unknown',
      }),
    );
  }

  const res = await apiFetch(session, `/v1/me/payslips/${id}/document`, {
    method: 'GET',
    headers: idToken ? { 'x-bos-id-token': idToken } : {},
  });
  if (!res.ok) {
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      body = text;
    }
    const err = new ApiError(
      res.status,
      `GET /v1/me/payslips/:id/document failed with ${res.status}`,
      body,
    );
    if (isStepUpRequired(err)) {
      return new Response(null, {
        status: 303,
        headers: { location: stepUpLoginUrl(`/api/me/payslips/${id}/document`) },
      });
    }
    return errorResponse(err);
  }

  const headers = new Headers({
    'cache-control': 'private, no-store',
    'content-disposition': 'inline; filename="payslip.pdf"',
    'content-type': 'application/pdf',
    'x-content-type-options': 'nosniff',
  });
  const length = res.headers.get('content-length');
  if (length !== null) headers.set('content-length', length);
  return new Response(res.body, { status: 200, headers });
}
