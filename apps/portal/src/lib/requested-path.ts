/**
 * The request header that carries the path and query a visitor asked for, from the proxy to the server layouts,
 * which cannot see the URL. The proxy always sets it, overwriting any value the browser sent, and a layout still
 * passes it through `safeReturnTo` before it becomes a sign-in `returnTo`.
 */
export const REQUESTED_PATH_HEADER = 'x-bos-requested-path';
