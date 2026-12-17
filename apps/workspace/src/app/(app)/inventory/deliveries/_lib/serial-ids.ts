import 'server-only';

import { listStockSerials } from '@/lib/api-serials';
import type { Session } from '@/lib/session';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

/** Turns the serial numbers a SerialPicker posted into unit ids: units of the item in stock at the location. Unknown numbers come back in `missing`. */
export async function serialIdsFor(
  session: Session,
  input: { itemId: string; locationId: string; serialNos: readonly string[] },
): Promise<{ ids: string[]; missing: string[] }> {
  if (input.serialNos.length === 0) return { ids: [], missing: [] };

  const byNumber = new Map<string, string>();
  const wanted = new Set(input.serialNos.map((number) => number.toLowerCase()));
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { items } = await listStockSerials(session, {
      itemId: input.itemId,
      locationId: input.locationId,
      status: ['in_stock'],
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    });
    for (const item of items) byNumber.set(item.serialNo.toLowerCase(), item.id);
    if (items.length < PAGE_SIZE || [...wanted].every((number) => byNumber.has(number))) break;
  }

  const ids: string[] = [];
  const missing: string[] = [];
  for (const serialNo of input.serialNos) {
    const id = byNumber.get(serialNo.toLowerCase());
    if (id === undefined) missing.push(serialNo);
    else ids.push(id);
  }
  return { ids, missing };
}
