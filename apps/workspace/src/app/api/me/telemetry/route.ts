import { TelemetryPreferenceSchema } from '@bos/contracts';
import { NextResponse } from 'next/server';

import { apiFetch } from '@/lib/api';
import { forbiddenOrigin, isSameOrigin } from '@/lib/bff';
import { getSession } from '@/lib/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'cache-control': 'no-store', 'content-type': 'application/json' } as const;

export async function GET(): Promise<Response> {
  const session = await getSession({ slide: false });
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  const upstream = await apiFetch(session, '/v1/me/telemetry', { method: 'GET' });
  const text = await upstream.text();
  return new Response(text, { status: upstream.status, headers: NO_STORE });
}

export async function PATCH(req: Request): Promise<Response> {
  if (!isSameOrigin(req)) return forbiddenOrigin();
  const session = await getSession({ slide: false });
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const parsed = TelemetryPreferenceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_preference' }, { status: 400 });
  }
  const upstream = await apiFetch(session, '/v1/me/telemetry', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(parsed.data),
  });
  const text = await upstream.text();
  return new Response(text, { status: upstream.status, headers: NO_STORE });
}
