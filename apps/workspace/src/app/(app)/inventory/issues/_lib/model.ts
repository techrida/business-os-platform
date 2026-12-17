import type {
  ReverseStockIssueBody,
  StockIssuePurpose,
  StockIssueStatus,
  StockIssueView,
} from '@bos/contracts';

export const ISSUES_PATH = '/inventory/issues';
export const NO_STOCK_ACCESS = 'Your roles do not include stock.';
export const NO_MOVE_ACCESS =
  'Issuing stock is for the warehouse. Ask an administrator if you need it.';

export const ISSUE_STATUS_LABEL: Readonly<Record<StockIssueStatus, string>> = {
  draft: 'Draft',
  posted: 'Posted',
  discarded: 'Discarded',
};

export const ISSUE_PURPOSE_LABEL: Readonly<Record<StockIssuePurpose, string>> = {
  project: 'Project',
  internal_use: 'Internal use',
  fixed_asset: 'Fixed asset',
};

export function issueHeading(view: Pick<StockIssueView, 'number' | 'isReversal'>): string {
  if (view.number === null) return 'Draft issue';
  return view.isReversal ? 'Undo ' + view.number : 'Issue ' + view.number;
}

export function quantityText(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return /^-0+$/.test(trimmed) ? '0' : trimmed;
}

export function serialCount(quantity: string): number {
  const parsed = /^\d+(?:\.\d+)?$/.test(quantity) ? Number(quantity) : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function wholeUndoLines(view: StockIssueView): ReverseStockIssueBody['lines'] {
  return view.lines.map((line) => ({
    issueLineId: line.id,
    quantity: line.quantity,
    ...(line.serials.length > 0 ? { serialIds: line.serials.map((serial) => serial.id) } : {}),
  }));
}
