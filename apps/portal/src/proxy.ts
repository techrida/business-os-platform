import { NextResponse, type NextRequest } from 'next/server';

import { REQUESTED_PATH_HEADER } from '@/lib/requested-path';

/**
 * Hands the requested path and query to the server layouts, so a signed-out visitor who opened a deep link comes
 * back to it after sign-in. The value is the request's own URL and replaces any header the client sent under the
 * same name. Requests with a body never reach the proxy (see `config`), so the layouts still check the value.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set(REQUESTED_PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: [
    {
      // Pages only: not Next.js assets, the sign-in routes themselves, or API routes.
      source: '/((?!_next/|auth/|api/|favicon.ico).*)',
      // Never a request with a body. Next buffers the body of a request the proxy runs for and cuts
      // it off at 10 MiB, which would truncate the uploads route handlers next to the pages accept.
      missing: [
        { type: 'header', key: 'content-length' },
        { type: 'header', key: 'transfer-encoding' },
      ],
    },
  ],
};
