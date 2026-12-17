import 'server-only';

import { listStockBatches } from '@/lib/api-serials';
import { serialIdsFor } from '@/lib/inventory-serials.server';
import type { Session } from '@/lib/session';

export interface SerialLineRequest {
  errorKey: string;
  itemId: string;
  locationId: string;
  names: readonly string[];
  assign: (ids: string[]) => void;
}

/** Resolves serial names to unit UUIDs across lines, recording missing or cross-line duplicate errors. */
export async function resolveSerialLines(
  session: Session,
  requests: readonly SerialLineRequest[],
  errors: Record<string, string>,
): Promise<void> {
  const seenSerialIds = new Set<string>();
  for (const request of requests) {
    const { ids, missing } = await serialIdsFor(session, {
      itemId: request.itemId,
      locationId: request.locationId,
      serialNos: request.names,
    });
    if (missing.length > 0) {
      const first = missing[0];
      if (first !== undefined) {
        errors[request.errorKey] = `Serial ${first} is not in stock at this location.`;
      }
      continue;
    }
    let duplicateName: string | undefined;
    for (let index = 0; index < ids.length; index += 1) {
      const normalizedId = ids[index]?.toLowerCase();
      if (normalizedId && seenSerialIds.has(normalizedId)) {
        duplicateName = request.names[index];
        break;
      }
      if (normalizedId) seenSerialIds.add(normalizedId);
    }
    if (duplicateName !== undefined) {
      errors[request.errorKey] = `Serial ${duplicateName} is listed twice.`;
      continue;
    }
    request.assign(ids);
  }
}

export async function findBatchId(
  session: Session,
  itemId: string,
  batchNo: string,
  limit = 100,
): Promise<string | undefined> {
  const page = await listStockBatches(session, { itemId, q: batchNo, limit, offset: 0 });
  return page.items.find((item) => item.batchNo.toLowerCase() === batchNo.toLowerCase())?.id;
}
