/**
 * The request header that carries the path and query a visitor asked for, from the proxy to the server layouts,
 * which cannot see the URL. On a page load the proxy sets it, overwriting any value the client sent. A request with
 * a body skips the proxy, so there the value is whatever the client sent, if anything: a layout always passes it
 * through `safeReturnTo` before it becomes a sign-in `returnTo`.
 */
export const REQUESTED_PATH_HEADER = 'x-bos-requested-path';
