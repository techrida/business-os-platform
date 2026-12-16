import {
  VENDOR_RETURN_STATUSES,
  type CustomerReturnStatus,
  type StockReturnDisposition,
  type StockReturnLineView,
  type StockReturnView,
} from '@bos/contracts';

type VendorReturnStatus = (typeof VENDOR_RETURN_STATUSES)[number];

export const RETURNS_PATH = '/inventory/returns';
export const NO_STOCK_ACCESS = 'Your roles do not include stock.';
export const NO_RETURN_ACCESS = 'Your roles do not include returns.';

export const CUSTOMER_RETURN_STATUS_LABEL: Readonly<Record<CustomerReturnStatus, string>> = {
  draft: 'Draft',
  authorised: 'Authorised',
  received: 'Received',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

export const VENDOR_RETURN_STATUS_LABEL: Readonly<Record<VendorReturnStatus, string>> = {
  draft: 'Draft',
  dispatched: 'Dispatched',
  settled: 'Settled',
  cancelled: 'Cancelled',
};

export const DISPOSITION_LABEL: Readonly<Record<StockReturnDisposition, string>> = {
  restock: 'Restock',
  scrap: 'Scrap',
  return_to_vendor: 'Return to vendor',
};

export function returnHeading(view: Pick<StockReturnView, 'number'>): string {
  return view.number === null ? 'Draft return' : `Return ${view.number}`;
}

export function decisionText(
  line: Pick<StockReturnLineView, 'disposition' | 'dispositionDocumentId'>,
): string {
  if (line.disposition === null) return 'Not decided';
  if (line.disposition === 'return_to_vendor' && line.dispositionDocumentId === null) {
    return 'Waiting for a return to vendor';
  }
  return DISPOSITION_LABEL[line.disposition];
}

export function lineMayBeDecided(
  line: Pick<StockReturnLineView, 'disposition' | 'dispositionDocumentId'>,
): boolean {
  return (
    line.disposition === null ||
    (line.disposition === 'return_to_vendor' && line.dispositionDocumentId === null) ||
    line.disposition === 'scrap'
  );
}

export function newVendorReturnHref(
  q: { receiptId: string } | { returnLineId: string },
): string {
  return 'receiptId' in q
    ? `${RETURNS_PATH}/new-vendor?receiptId=${encodeURIComponent(q.receiptId)}`
    : `${RETURNS_PATH}/new-vendor?returnLineId=${encodeURIComponent(q.returnLineId)}`;
}
