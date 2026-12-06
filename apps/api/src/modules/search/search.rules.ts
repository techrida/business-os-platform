// Pure rules of the global search: the type list a caller asks for, the grouping of hits, and the short-query error.
import type { SearchGroup } from '@bos/contracts';
import { BadRequestException } from '@nestjs/common';

import type { SearchProvider } from './search-provider';

/** One row of the search statement. */
export interface SearchRow {
  type: string;
  id: string;
  title: string;
  subtitle: string | null;
  status: string | null;
  rank: number;
}

export const searchTooShort = (): BadRequestException =>
  new BadRequestException({ code: 'search_too_short', message: 'Type at least 2 characters.' });

/** `types=lead, ,invoice` gives ['lead', 'invoice']; absent gives undefined (every type). */
export function parseTypes(types: string | undefined): string[] | undefined {
  if (types === undefined) return undefined;
  return types
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t !== '');
}

/** The rows grouped per provider, in provider order; a provider with no row is left out. */
export function groupHits(
  rows: readonly SearchRow[],
  providers: readonly SearchProvider[],
  q: string,
): SearchGroup[] {
  return providers.flatMap((provider) => {
    const mine = rows.filter((r) => r.type === provider.type);
    if (mine.length === 0) return [];
    return [
      {
        type: provider.type,
        label: provider.label,
        listHref: `${provider.listPath}?q=${encodeURIComponent(q)}`,
        hits: mine.map((r) => ({
          type: r.type,
          id: r.id,
          title: r.title,
          subtitle: r.subtitle,
          status: r.status,
          href: provider.link(r.id),
        })),
      },
    ];
  });
}
