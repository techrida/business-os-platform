// Moved from `list-query.ts` so client files can read them without the zod schemas; that file re-exports them.

/** A search shorter than this is ignored: two characters match too much to be a useful narrowing. */
export const MIN_SEARCH_LENGTH = 2;

export const DEFAULT_ROWS = 25;

export const ROWS_OPTIONS = [10, 25, 50, 100] as const;
