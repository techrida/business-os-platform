// Supply's posting event types (P7 unit S22; names/supply/api.md section 5). Finance F35 owns their rules and roles.
// Supply sends amounts and the item category, never an account. Filled whole by S22; no later unit edits this file.
import type { PostingEventType } from './registry.js';

export const SUPPLY_GOODS_RECEIPT_CONFIRMED = 'supply.goods_receipt.confirmed';
export const SUPPLY_GOODS_RECEIPT_REVERSED = 'supply.goods_receipt.reversed';
export const SUPPLY_BILL_VARIANCE_POSTED = 'supply.bill_variance.posted';
export const SUPPLY_BILL_VARIANCE_REVERSED = 'supply.bill_variance.reversed';
export const SUPPLY_DISPATCH_CONFIRMED = 'supply.dispatch.confirmed';
export const SUPPLY_CUSTOMER_RETURN_RECEIVED = 'supply.customer_return.received';
export const SUPPLY_VENDOR_RETURN_DISPATCHED = 'supply.vendor_return.dispatched';
export const SUPPLY_STOCK_ADJUSTED = 'supply.stock.adjusted';
export const SUPPLY_STOCK_ISSUE_CONFIRMED = 'supply.stock_issue.confirmed';
export const SUPPLY_STOCK_ISSUE_REVERSED = 'supply.stock_issue.reversed';

export const SUPPLY_POSTING_EVENTS = [
  {
    eventType: SUPPLY_GOODS_RECEIPT_CONFIRMED,
    owner: 'supply',
    sourceTypes: ['receipt'],
    components: [
      { key: 'inventory', meaning: 'Receipt value of the stock lines', required: false },
    ],
    reversedBy: SUPPLY_GOODS_RECEIPT_REVERSED,
  },
  {
    eventType: SUPPLY_GOODS_RECEIPT_REVERSED,
    owner: 'supply',
    sourceTypes: ['receipt'],
    components: [],
  },
  {
    eventType: SUPPLY_BILL_VARIANCE_POSTED,
    owner: 'supply',
    sourceTypes: ['vendor_bill'],
    components: [
      {
        key: 'stock_up',
        meaning: 'Bill above receipt value, for the part still on hand',
        required: false,
      },
      {
        key: 'stock_down',
        meaning: 'Bill below receipt value, for the part still on hand',
        required: false,
      },
      {
        key: 'ppv_loss',
        meaning: 'Bill above receipt value, for the part already gone',
        required: false,
      },
      {
        key: 'ppv_gain',
        meaning: 'Bill below receipt value, for the part already gone',
        required: false,
      },
    ],
    reversedBy: SUPPLY_BILL_VARIANCE_REVERSED,
  },
  {
    eventType: SUPPLY_BILL_VARIANCE_REVERSED,
    owner: 'supply',
    sourceTypes: ['vendor_bill'],
    components: [],
  },
  {
    eventType: SUPPLY_DISPATCH_CONFIRMED,
    owner: 'supply',
    sourceTypes: ['delivery_order'],
    components: [{ key: 'cogs', meaning: 'Cost of the goods dispatched', required: false }],
  },
  {
    eventType: SUPPLY_CUSTOMER_RETURN_RECEIVED,
    owner: 'supply',
    sourceTypes: ['stock_return'],
    components: [
      {
        key: 'cogs_returned',
        meaning: 'Original cost of the goods that came back',
        required: false,
      },
    ],
  },
  {
    eventType: SUPPLY_VENDOR_RETURN_DISPATCHED,
    owner: 'supply',
    sourceTypes: ['stock_return'],
    components: [
      { key: 'unbilled', meaning: 'Value of returned goods not yet billed', required: false },
      { key: 'billed', meaning: 'Value of returned goods already billed', required: false },
    ],
  },
  {
    eventType: SUPPLY_STOCK_ADJUSTED,
    owner: 'supply',
    sourceTypes: ['stock_adjustment'],
    components: [
      { key: 'gain', meaning: 'Stock found or counted above the system', required: false },
      {
        key: 'loss',
        meaning: 'Stock damaged, lost, scrapped or counted below the system',
        required: false,
      },
      { key: 'landed_cost', meaning: 'Landed cost added to stock on hand', required: false },
      {
        key: 'opening_balance',
        meaning: 'Opening stock billed before these books began',
        required: false,
      },
      {
        key: 'opening_from_expense',
        meaning: 'Opening stock already expensed in these books (inventory side)',
        required: false,
      },
      {
        key: 'opening_expense_credit',
        meaning: 'Opening stock already expensed in these books (expense side)',
        required: false,
      },
      {
        key: 'opening_unbilled',
        meaning: 'Opening stock received and not yet billed',
        required: false,
      },
      {
        key: 'opening_unbilled_used',
        meaning: 'Goods received, not billed and already used',
        required: false,
      },
    ],
  },
  {
    eventType: SUPPLY_STOCK_ISSUE_CONFIRMED,
    owner: 'supply',
    sourceTypes: ['stock_issue'],
    components: [
      { key: 'issue_project', meaning: 'Cost of stock issued to a project', required: false },
      {
        key: 'issue_internal',
        meaning: 'Cost of stock issued for internal use',
        required: false,
      },
      {
        key: 'issue_fixed_asset',
        meaning: 'Cost of stock issued as a fixed asset',
        required: false,
      },
    ],
    reversedBy: SUPPLY_STOCK_ISSUE_REVERSED,
  },
  {
    eventType: SUPPLY_STOCK_ISSUE_REVERSED,
    owner: 'supply',
    sourceTypes: ['stock_issue'],
    components: [],
  },
] as const satisfies readonly PostingEventType[];
