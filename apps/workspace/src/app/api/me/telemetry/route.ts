import { NextResponse } from 'next/server';

import { apiFetch } from '@/lib/api';
import { getSession } from '@/lib/session';

export async function PATCH(req: Request): Promise<Response> {
  const session = await getSession({ slide: false });
  if (!session) return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  const upstream = await apiFetch(session, '/v1/me/telemetry', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await upstream.text();
  return new Response(text, {
    status: upstream.status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
