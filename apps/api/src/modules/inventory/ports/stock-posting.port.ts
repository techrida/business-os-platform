// The seam a stock movement crosses into Finance's ledger (P7). S22 binds the real adapter; until then the default
// adapter checks the event and records nothing.
import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';

export const STOCK_POSTING_PORT = Symbol('INVENTORY_STOCK_POSTING_PORT');

/** The ten posting events Supply hands to Finance (names/supply/api.md section 5). */
export const STOCK_POSTING_EVENT_TYPES = [
  'supply.goods_receipt.confirmed',
  'supply.goods_receipt.reversed',
  'supply.bill_variance.posted',
  'supply.bill_variance.reversed',
  'supply.dispatch.confirmed',
  'supply.customer_return.received',
  'supply.vendor_return.dispatched',
  'supply.stock.adjusted',
  'supply.stock_issue.confirmed',
  'supply.stock_issue.reversed',
] as const;
export type StockPostingEventType = (typeof STOCK_POSTING_EVENT_TYPES)[number];

/**
 * Local structural copy of Finance's PostingEventV2 (names/finance/api.md section 2), until Finance F01's type is
 * imported here by S22. Field names and types must stay identical to Finance's.
 */
export interface PostingEventV2 {
  eventType: string;
  sourceType: string;
  sourceId: string;
  accountingDate: string;
  documentDate: string;
  documentNumber?: string;
  currency: 'NPR' | 'INR' | 'USD';
  fxRate: string;
  fxSource?: string | null;
  fxDate?: string | null;
  party?: { kind: 'customer' | 'vendor' | 'employee'; id: string };
  components: {
    key: string;
    amount: string;
    amountNpr: string;
    link?: { ownerType: string; ownerId: string };
    dims?: {
      projectId?: string;
      costCenterId?: string;
      departmentId?: string;
      employeeId?: string;
      taxCodeId?: string;
      withholdingCodeId?: string;
      openItemId?: string;
      assetId?: string;
    };
    memo?: string;
  }[];
  reverses?: { sourceType: string; sourceId: string; eventType: string };
}

export interface StockPostingPort {
  post(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    event: PostingEventV2,
  ): Promise<{ created: boolean; accountingDate: string }>;
}
