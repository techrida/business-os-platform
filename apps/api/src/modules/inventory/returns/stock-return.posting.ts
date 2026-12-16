// Posting event of a received customer return (P7 unit S34; names/supply/api.md section 5 event 6).
import { SUPPLY_CUSTOMER_RETURN_RECEIVED, type PostingEventV2 } from '@bos/contracts';
import { Dec } from '@bos/money-rules';

export interface CustomerReturnPostingInput {
  returnId: string;
  number: string;
  receivedOn: string;
  customerPartyId: string;
  projectId: string | null;
  lines: readonly { valueNpr: string; categoryId: string }[];
}
/** Event 6 of names/supply/api.md section 5; null when every value is zero. */
export function buildCustomerReturnPostingEvent(
  input: CustomerReturnPostingInput,
): PostingEventV2 | null {
  const byCategory = new Map<string, Dec>();
  for (const line of input.lines) {
    const sum = (byCategory.get(line.categoryId) ?? new Dec(0)).plus(new Dec(line.valueNpr));
    byCategory.set(line.categoryId, sum);
  }
  const groups = [...byCategory.entries()]
    .filter(([, sum]) => !sum.isZero())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (groups.length === 0) return null;
  return {
    eventType: SUPPLY_CUSTOMER_RETURN_RECEIVED,
    sourceType: 'stock_return',
    sourceId: input.returnId,
    accountingDate: input.receivedOn,
    documentDate: input.receivedOn,
    documentNumber: input.number,
    currency: 'NPR',
    fxRate: '1',
    party: { kind: 'customer', id: input.customerPartyId },
    components: groups.map(([categoryId, sum]) => ({
      key: 'cogs_returned',
      amount: sum.toFixed(2),
      amountNpr: sum.toFixed(2),
      link: { ownerType: 'catalog_category', ownerId: categoryId },
      ...(input.projectId ? { dims: { projectId: input.projectId } } : {}),
    })),
  };
}
