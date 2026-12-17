// Moved from `vitals.ts` so client files (notably the root error boundary) can read them without
// pulling the zod schemas into every page; that file re-exports them.

/** Longest path a page error report carries. Same limit as a vitals route. */
export const PAGE_ERROR_ROUTE_MAX = 200;

/** The digest shape the API accepts: what Next.js puts on a server render error. */
export const PAGE_ERROR_DIGEST_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
