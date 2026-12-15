import type { StockTransferStatus, StockTransferView } from '@bos/contracts';
import { Dec } from '@bos/locale';

export const TRANSFERS_PATH = '/inventory/transfers';
export const NO_STOCK_ACCESS = 'Your roles do not include stock.';
export const NO_MOVE_ACCESS =
  'Moving stock is for the warehouse. Ask an administrator if you need it.';

export const TRANSFER_STATUS_LABEL: Readonly<Record<StockTransferStatus, string>> = {
  draft: 'Draft',
  dispatched: 'In transit',
  received: 'Received',
  cancelled: 'Cancelled',
};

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
