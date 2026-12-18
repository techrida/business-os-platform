import type { StockTransferStatus, StockTransferView } from '@bos/contracts';
import { Dec } from '@bos/locale';

import { NO_STOCK_ACCESS } from '@/components/supply/format';
import { STOCK_STATUS_LABELS } from '@/components/supply/stock-status-badge';

export { NO_STOCK_ACCESS };

export const TRANSFERS_PATH = '/inventory/transfers';
export const NO_MOVE_ACCESS =
  'Moving stock is for the warehouse. Ask an administrator if you need it.';

export const TRANSFER_STATUS_LABEL = STOCK_STATUS_LABELS.transfer as Readonly<
  Record<StockTransferStatus, string>
>;

export function transferHeading(view: Pick<StockTransferView, 'number'>): string {
  return view.number === null ? 'Draft transfer' : `Transfer ${view.number}`;
}

export function quantityText(value: string): string {
  return new Dec(value).toDecimalPlaces(4).toString();
}

export function serialCount(quantity: string): number {
  const count = new Dec(quantity);
  return count.isInteger() ? count.toNumber() : 0;
}

export function receiveDefaults(
  view: StockTransferView,
): { lineId: string; toLocationId: string | null }[] {
  return view.lines.map((line) => ({ lineId: line.id, toLocationId: line.toLocationId }));
}
