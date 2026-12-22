import { NextResponse } from 'next/server';
import { z } from 'zod';

import {
  CMS_COOKIE_NAME,
  createCmsSessionToken,
  getCmsSessionCookieOptions,
  requireCmsSession,
  verifyCmsPassword,
} from '@/lib/cms-auth';

export const dynamic = 'force-dynamic';

const LoginBodySchema = z.object({
  password: z.string().min(1, 'Enter the Docs CMS password.'),
});

export async function GET() {
  const session = await requireCmsSession();
  if (!session) {
    return NextResponse.json(
      { authenticated: false },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  return NextResponse.json(
    { authenticated: true, expiresAt: session.expiresAt },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function POST(req: Request) {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON request body.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const parsed = LoginBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Enter the Docs CMS password.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!verifyCmsPassword(parsed.data.password)) {
    return NextResponse.json(
      { error: 'Incorrect password.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const { token, expiresAt } = createCmsSessionToken();
  const response = NextResponse.json(
    { authenticated: true, expiresAt },
    { headers: { 'Cache-Control': 'no-store' } },
  );
  response.cookies.set(CMS_COOKIE_NAME, token, getCmsSessionCookieOptions(req));
  return response;
}

export function DELETE(req: Request) {
  const response = NextResponse.json(
    { authenticated: false },
    { headers: { 'Cache-Control': 'no-store' } },
  );
  response.cookies.set(CMS_COOKIE_NAME, '', getCmsSessionCookieOptions(req, 0));
  return response;
}
