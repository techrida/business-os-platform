import type {
  ReverseStockIssueBody,
  StockIssuePurpose,
  StockIssueStatus,
  StockIssueView,
} from '@bos/contracts';

import { NO_STOCK_ACCESS, quantityText, serialCount } from '@/components/supply/format';
import { STOCK_STATUS_LABELS } from '@/components/supply/stock-status-badge';

export { NO_STOCK_ACCESS, quantityText, serialCount };

export const ISSUES_PATH = '/inventory/issues';
export const NO_MOVE_ACCESS =
  'Issuing stock is for the warehouse. Ask an administrator if you need it.';

export const ISSUE_STATUS_LABEL = STOCK_STATUS_LABELS.issue as Readonly<
  Record<StockIssueStatus, string>
>;

export const ISSUE_PURPOSE_LABEL: Readonly<Record<StockIssuePurpose, string>> = {
  project: 'Project',
  internal_use: 'Internal use',
  fixed_asset: 'Fixed asset',
};

export function issueHeading(view: Pick<StockIssueView, 'number' | 'isReversal'>): string {
  if (view.number === null) return 'Draft issue';
  return view.isReversal ? 'Undo ' + view.number : 'Issue ' + view.number;
}

export function wholeUndoLines(view: StockIssueView): ReverseStockIssueBody['lines'] {
  return view.lines.map((line) => ({
    issueLineId: line.id,
    quantity: line.quantity,
    ...(line.serials.length > 0 ? { serialIds: line.serials.map((serial) => serial.id) } : {}),
  }));
}
