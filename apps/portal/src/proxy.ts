import { NextResponse, type NextRequest } from 'next/server';

import { REQUESTED_PATH_HEADER } from '@/lib/requested-path';

/**
 * Hands the requested path and query to the server layouts, so a signed-out visitor who opened a deep link comes
 * back to it after sign-in. The value is the request's own URL: a header the browser sent under the same name is
 * replaced, never trusted.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set(REQUESTED_PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only: not Next.js assets, the sign-in routes themselves, or API routes.
  matcher: ['/((?!_next/|auth/|api/|favicon.ico).*)'],
};
