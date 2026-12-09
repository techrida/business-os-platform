import { NextResponse, type NextRequest } from 'next/server';

import { buildContentSecurityPolicy, CSP_HEADER, issuerOriginOf, newNonce } from '@/lib/csp';
import { REQUESTED_PATH_HEADER, requestedPath } from '@/lib/requested-path';

/**
 * Hands the requested path and query to the server layouts, so a signed-out visitor who opened a deep link comes
 * back to it after sign-in. The value is the request's own URL and replaces any header the client sent under the
 * same name. Requests with a body never reach the proxy (see `config`), so the layouts still check the value.
 * It also gives every page a fresh nonce and the policy that carries it: Next.js reads the nonce from the request
 * header when it renders, and the browser enforces the same policy from the response header.
 */
export function proxy(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const portalFormOrigin =
    process.env.BOS_DEV_TOOLS === '1' ? issuerOriginOf(process.env.PORTAL_PUBLIC_URL) : null;
  const policy = buildContentSecurityPolicy({
    nonce,
    issuerOrigin: issuerOriginOf(process.env.OIDC_ISSUER),
    portalFormOrigin,
    dev: process.env.NODE_ENV === 'development',
    frameAncestors: "'none'",
  });
  const headers = new Headers(request.headers);
  headers.set(REQUESTED_PATH_HEADER, requestedPath(request.nextUrl));
  headers.set(CSP_HEADER, policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(CSP_HEADER, policy);
  return response;
}

export const config = {
  matcher: [
    {
      // Pages only: not Next.js assets, the sign-in routes themselves, or API routes.
      // Also not the two sign-in route handlers or the document previews, which stream PDF bytes and keep their own frame
      // rule from next.config.ts. /auth/error and the /auth/logout confirmation page (it posts to the issuer) get a nonce.
      source: '/((?!_next/|api/|favicon.ico|auth/login|auth/callback|.*/document/preview).*)',
      // Never a request with a body. Next buffers the body of a request the proxy runs for and cuts
      // it off at 10 MiB, which would truncate the uploads route handlers next to the pages accept.
      missing: [
        { type: 'header', key: 'content-length' },
        { type: 'header', key: 'transfer-encoding' },
      ],
    },
  ],
};
