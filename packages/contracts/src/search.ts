// Contracts of the global search (NFR-3.8a, unit C06). One request searches every record type the caller may read,
// up to `limit` hits per type, grouped by type.
import { z } from 'zod';

import { MIN_SEARCH_LENGTH } from './list-query.js';

export const SEARCH_HITS_PER_TYPE = 5;

export const SearchQuerySchema = z.object({
  q: z.string().trim().min(MIN_SEARCH_LENGTH).max(100),
  /** Comma-separated type keys; absent means every type. */
  types: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(10).default(SEARCH_HITS_PER_TYPE),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

export const SearchHitSchema = z.object({
  type: z.string(),
  id: z.guid(),
  title: z.string(),
  subtitle: z.string().nullable(),
  status: z.string().nullable(),
  href: z.string(),
});
export type SearchHit = z.infer<typeof SearchHitSchema>;

export const SearchGroupSchema = z.object({
  type: z.string(),
  label: z.string(),
  /** The type's list with `?q=` applied. */
  listHref: z.string(),
  hits: z.array(SearchHitSchema),
});
export type SearchGroup = z.infer<typeof SearchGroupSchema>;

export const SearchResultSchema = z.object({ q: z.string(), groups: z.array(SearchGroupSchema) });
export type SearchResult = z.infer<typeof SearchResultSchema>;
