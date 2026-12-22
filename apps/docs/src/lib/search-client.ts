import type { SearchIndexEntry } from './docs-store';

let cachedEntries: SearchIndexEntry[] | null = null;
let inflight: Promise<SearchIndexEntry[]> | null = null;

export async function loadSearchIndex(): Promise<SearchIndexEntry[]> {
  if (cachedEntries) return cachedEntries;
  if (!inflight) {
    inflight = fetch('/api/docs-search')
      .then((res) => (res.ok ? res.json() : { entries: [] }))
      .then((data: { entries?: SearchIndexEntry[] }) => {
        cachedEntries = Array.isArray(data.entries) ? data.entries : [];
        return cachedEntries;
      })
      .catch(() => {
        inflight = null;
        return [];
      });
  }
  return inflight;
}

export function getCachedSearchIndex(): SearchIndexEntry[] | null {
  return cachedEntries;
}
