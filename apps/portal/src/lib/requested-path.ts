/**
 * The request header that carries the path and query a visitor asked for, from the proxy to the server layouts,
 * which cannot see the URL. On a page load the proxy sets it, overwriting any value the client sent. A request with
 * a body skips the proxy, so there the value is whatever the client sent, if anything: a layout always passes it
 * through `safeReturnTo` before it becomes a sign-in `returnTo`.
 */
export const REQUESTED_PATH_HEADER = 'x-bos-requested-path';

/** The page and query a visitor asked for, without the parts a client-side page change adds. */
export function requestedPath(url: URL): string {
  void url;
  throw new Error('not implemented');
}
