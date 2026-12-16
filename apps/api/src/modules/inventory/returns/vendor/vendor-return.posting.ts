// Posting event of a dispatched vendor return (P7 unit S35; names/supply/api.md section 5 event 7).
import { SUPPLY_VENDOR_RETURN_DISPATCHED, type PostingEventV2 } from '@bos/contracts';
import { Dec } from '@bos/money-rules';

export interface VendorReturnPostingInput {
  returnId: string;
  number: string;
  dispatchedOn: string;
  vendorId: string;
  projectId: string | null;
  lines: readonly { unbilledNpr: string; billedNpr: string; categoryId: string }[];
}
/** Event 7 of names/supply/api.md section 5; null when every amount is zero. */
export function buildVendorReturnPostingEvent(
  input: VendorReturnPostingInput,
): PostingEventV2 | null {
  const byCategory = new Map<string, { unbilled: Dec; billed: Dec }>();
  for (const line of input.lines) {
    const sums = byCategory.get(line.categoryId) ?? { unbilled: new Dec(0), billed: new Dec(0) };
    sums.unbilled = sums.unbilled.plus(new Dec(line.unbilledNpr));
    sums.billed = sums.billed.plus(new Dec(line.billedNpr));
    byCategory.set(line.categoryId, sums);
  }
  const groups = [...byCategory.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const components: NonNullable<PostingEventV2['components']> = [];
  for (const [categoryId, sums] of groups) {
    const link = { ownerType: 'catalog_category' as const, ownerId: categoryId };
    const dims = input.projectId ? { dims: { projectId: input.projectId } } : {};
    if (sums.unbilled.gt(0)) {
      components.push({
        key: 'unbilled',
        amount: sums.unbilled.toFixed(2),
        amountNpr: sums.unbilled.toFixed(2),
        link,
        ...dims,
      });
    }
    if (sums.billed.gt(0)) {
      components.push({
        key: 'billed',
        amount: sums.billed.toFixed(2),
        amountNpr: sums.billed.toFixed(2),
        link,
        ...dims,
      });
    }
  }
  if (components.length === 0) return null;
  return {
    eventType: SUPPLY_VENDOR_RETURN_DISPATCHED,
    sourceType: 'stock_return',
    sourceId: input.returnId,
    accountingDate: input.dispatchedOn,
    documentDate: input.dispatchedOn,
    documentNumber: input.number,
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'vendor', id: input.vendorId },
    components,
  };
}
