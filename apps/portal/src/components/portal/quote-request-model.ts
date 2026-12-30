// Pure rules of the portal quote request form: line totals, estimated total, validation and the payload.
import type { PortalQuoteRequestCatalogItem } from '@bos/contracts';
import { Dec, plainAmount } from '@bos/locale';

export interface QuoteRequestLineDraft {
  key: string;
  itemText: string;
  catalogItemId: string | null;
  quantity: string;
}

export interface QuoteRequestLineWithRate extends QuoteRequestLineDraft {
  unitPrice: string | null;
}

export const emptyLine = (key: string): QuoteRequestLineDraft => ({
  key,
  itemText: '',
  catalogItemId: null,
  quantity: '1',
});

export const plainQuantity = (raw: string): string => {
  const plain = plainAmount(raw);
  return plain.startsWith('.') ? `0${plain}` : plain;
};

/** The catalogue item an exact typed name (or code) stands for, so a typed match keeps its id and rate. */
export function matchCatalogItem(
  catalog: readonly PortalQuoteRequestCatalogItem[],
  text: string,
): PortalQuoteRequestCatalogItem | undefined {
  const needle = text.trim().toLowerCase();
  if (needle === '') return undefined;
  return catalog.find(
    (item) =>
      item.name.toLowerCase() === needle ||
      item.code.toLowerCase() === needle ||
      `${item.name} (${item.code})`.toLowerCase() === needle,
  );
}

/** Quantity times rate, rounded half up to 2 decimals; null when either is missing or invalid. */
export function lineAmount(quantity: string, rate: string | null): string | null {
  if (rate === null) return null;
  const plain = plainQuantity(quantity);
  if (!/^\d+(\.\d+)?$/.test(plain)) return null;
  const qty = new Dec(plain);
  if (!qty.gt(0)) return null;
  return qty.times(rate).toDecimalPlaces(2, Dec.ROUND_HALF_UP).toFixed(2);
}

/** The sum of the priced lines; unpriced lines (To be quoted) add nothing. */
export function estimatedTotal(lines: readonly QuoteRequestLineWithRate[]): string {
  let total = new Dec(0);
  for (const line of lines) {
    const amount = lineAmount(line.quantity, line.unitPrice);
    if (amount !== null) total = total.plus(amount);
  }
  return total.toFixed(2);
}

/** Why `line` cannot be submitted, or null. */
export function lineProblem(
  line: Pick<QuoteRequestLineDraft, 'itemText' | 'quantity'>,
): string | null {
  if (line.itemText.trim() === '') return 'Choose an item or type what you need.';
  const plain = plainQuantity(line.quantity);
  if (!/^\d+(\.\d+)?$/.test(plain) || !new Dec(plain).gt(0)) {
    return 'Enter a quantity above zero.';
  }
  return null;
}

export function requestProblem(lines: readonly QuoteRequestLineDraft[]): string | null {
  if (lines.length === 0) return 'Add at least one item.';
  for (const line of lines) {
    const problem = lineProblem(line);
    if (problem !== null) return problem;
  }
  return null;
}

export function payloadOf(
  lines: readonly QuoteRequestLineDraft[],
  notes: string,
): {
  notes?: string;
  lines: { catalogItemId: string | null; itemName: string; quantity: string }[];
} {
  const trimmed = notes.trim();
  return {
    ...(trimmed === '' ? {} : { notes: trimmed }),
    lines: lines.map((line) => ({
      catalogItemId: line.catalogItemId,
      itemName: line.itemText.trim(),
      quantity: plainQuantity(line.quantity),
    })),
  };
}
