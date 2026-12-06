import 'server-only';

import { SearchResultSchema, type SearchResult } from '@bos/contracts';

import { call, listQuery } from './api-procurement';
import type { Session } from './session';

/** `GET /v1/search`: grouped hits over the record types the caller may read (unit C06). */
export function searchRecords(
  session: Session,
  q: string,
  types?: readonly string[],
  limit?: number,
): Promise<SearchResult> {
  return call(
    session,
    listQuery('/v1/search', { q, types: types?.join(','), limit }),
    SearchResultSchema,
  );
}
