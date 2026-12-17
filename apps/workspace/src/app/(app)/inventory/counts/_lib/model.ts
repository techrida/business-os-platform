import {
  STOCK_COUNT_SCOPE_LABEL,
  STOCK_COUNT_STATUS_LABEL,
  type StockCountStatus,
} from '@bos/contracts';

import type { BadgeTone } from '@/app/(app)/procurement/orders/_lib/model';

export { STOCK_COUNT_SCOPE_LABEL, STOCK_COUNT_STATUS_LABEL };

export const STOCK_COUNTS_PATH = '/inventory/counts';
export const NO_COUNT_ACCESS = 'Your roles do not include stock counts.';

export function statusTone(status: StockCountStatus): BadgeTone {
  switch (status) {
    case 'counting':
      return 'info';
    case 'submitted':
    case 'adjusting':
      return 'warning';
    case 'closed':
      return 'success';
    case 'draft':
    case 'cancelled':
      return 'neutral';
  }
}
