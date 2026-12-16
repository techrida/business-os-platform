import type { ComboboxOption } from '@/components/ui/combobox-model';
import type { PickSearcher } from './pick-existing';

export const searchApprovedVendors: PickSearcher = async (query, signal) => {
  const res = await fetch(`/procurement/vendor-search?${new URLSearchParams({ q: query })}`, {
    cache: 'no-store',
    signal,
  });
  if (!res.ok) throw new Error(`Vendor search failed with ${res.status}`);
  const body = (await res.json()) as { vendors?: ComboboxOption[] };
  return body.vendors ?? [];
};
