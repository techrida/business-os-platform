// Pure rules for stock adjustments (unit S32): workflow spec, line validation, posting keys and management band.
import {
  STOCK_ADJUSTMENT_DOCUMENT_TYPE,
  STOCK_ADJUSTMENT_REASON_LABEL,
  type StockAdjustmentLineBody,
  type StockAdjustmentReasonCode,
  type StockAdjustmentSource,
  type StockOpeningCase,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';

export const STOCK_ADJUSTMENT_SERIES = 'ADJ';
export const STOCK_ADJUSTMENT_OWNER_TYPE = 'stock_adjustment';
export const STOCK_ADJUSTMENT_AUDIT_ENTITY = 'stock_adjustments';

/** Word-for-word copy in migration 0776 and in tools/seed-zitadel/src/workflow-specs.ts. */
export const STOCK_ADJUSTMENT_WORKFLOW_SPEC: unknown = {
  documentType: STOCK_ADJUSTMENT_DOCUMENT_TYPE,
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance approves every stock adjustment',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { all: [{ field: 'needsManagement', op: 'eq', value: true }] },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason:
          'Management approval because no limit is set in Settings or the adjustment is above it',
      },
      position: 'end',
      reason: 'Stock adjustment of NPR {totalValueNpr} needs Management',
    },
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

export interface RuleItem {
  id: string;
  code: string;
  itemType: 'stock' | 'non_stock' | 'service';
  tracking: 'none' | 'serial' | 'batch';
}

export class AdjustmentLineError extends Error {
  constructor(
    readonly code: 'bad_request' | 'item_not_stock' | 'serials_required' | 'batch_required',
    message: string,
  ) {
    super(message);
    this.name = 'AdjustmentLineError';
  }
}

const bad = (message: string) => new AdjustmentLineError('bad_request', message);

export function validateLines(
  input: {
    reasonCode: StockAdjustmentReasonCode;
    source: StockAdjustmentSource;
    lines: readonly StockAdjustmentLineBody[];
  },
  items: ReadonlyMap<string, RuleItem>,
): void {
  for (let i = 0; i < input.lines.length; i += 1) {
    const line = input.lines[i]!;
    const n = i + 1;

    const item = items.get(line.itemId);
    if (!item) throw bad(`Line ${n}: item not found.`);
    if (item.itemType !== 'stock') {
      throw new AdjustmentLineError(
        'item_not_stock',
        `Line ${n}: ${item.code} is not a stock item.`,
      );
    }

    const q = new Dec(line.quantityDelta);
    const hasSerials = (line.serialNos?.length ?? 0) > 0;
    const hasPlaceOrBatch =
      line.locationId !== undefined || line.batchId !== undefined || line.batchNo !== undefined;

    if (input.source === 'activation') {
      if (
        !q.isZero() ||
        hasPlaceOrBatch ||
        hasSerials ||
        line.valueNpr === undefined ||
        !new Dec(line.valueNpr).greaterThan(0) ||
        input.reasonCode !== 'opening_balance'
      ) {
        throw bad(`Line ${n}: a stock valuation start line changes value only.`);
      }
      continue;
    }

    if (input.reasonCode === 'landed_cost') {
      if (
        !q.isZero() ||
        hasPlaceOrBatch ||
        hasSerials ||
        line.openingCase !== undefined ||
        line.expenseAccountId !== undefined ||
        line.unitValueNpr !== undefined ||
        line.valueNpr === undefined ||
        !new Dec(line.valueNpr).greaterThan(0)
      ) {
        throw bad(
          `Line ${n}: a landed cost line adds value only: no quantity, place or serials, and a value above zero.`,
        );
      }
    } else if (input.reasonCode === 'opening_balance') {
      if (line.openingCase === 'unbilled_used') {
        if (
          !q.isZero() ||
          hasPlaceOrBatch ||
          hasSerials ||
          line.unitValueNpr !== undefined ||
          line.valueNpr === undefined ||
          !new Dec(line.valueNpr).greaterThan(0) ||
          line.expenseAccountId === undefined
        ) {
          throw bad(
            `Line ${n}: goods not billed and already used change value only and need the expense account.`,
          );
        }
        continue;
      }
      if (!q.greaterThan(0) || line.unitValueNpr === undefined || line.valueNpr !== undefined) {
        throw bad(`Line ${n}: an opening balance line adds stock with a unit value.`);
      }
      if (line.openingCase === 'billed_expensed' && line.expenseAccountId === undefined) {
        throw bad(`Line ${n}: choose the expense account the bill was booked to.`);
      }
      if (line.openingCase !== 'billed_expensed' && line.expenseAccountId !== undefined) {
        throw bad(
          `Line ${n}: an expense account is only for stock already expensed or already used.`,
        );
      }
    } else {
      if (
        line.openingCase !== undefined ||
        line.expenseAccountId !== undefined ||
        line.valueNpr !== undefined
      ) {
        throw bad(
          `Line ${n}: the opening case and expense account are only for an opening balance.`,
        );
      }
    }

    if (input.reasonCode === 'found' && !q.greaterThan(0)) {
      throw bad(
        `Line ${n}: ${STOCK_ADJUSTMENT_REASON_LABEL[input.reasonCode]} needs a quantity above zero.`,
      );
    }
    if (
      (input.reasonCode === 'damage' ||
        input.reasonCode === 'loss' ||
        input.reasonCode === 'scrap') &&
      !q.lessThan(0)
    ) {
      throw bad(
        `Line ${n}: ${STOCK_ADJUSTMENT_REASON_LABEL[input.reasonCode]} needs a quantity below zero.`,
      );
    }
    if (
      (input.reasonCode === 'count_variance' || input.reasonCode === 'correction') &&
      q.isZero()
    ) {
      throw bad(
        `Line ${n}: ${STOCK_ADJUSTMENT_REASON_LABEL[input.reasonCode]} needs a quantity other than zero.`,
      );
    }

    if (q.greaterThan(0) && line.unitValueNpr === undefined) {
      throw bad(`Line ${n}: enter the unit value of the stock added.`);
    }
    if (q.lessThan(0) && line.unitValueNpr !== undefined) {
      throw bad(`Line ${n}: a decrease takes its value from stock; do not enter a unit value.`);
    }
    if (!q.isZero() && line.locationId === undefined) {
      throw bad(`Line ${n}: choose the location.`);
    }

    if (item.tracking === 'serial') {
      if (!q.isZero()) {
        const absQ = q.abs();
        const serials = line.serialNos ?? [];
        const uniqueCount = new Set(serials.map((s) => s.trim().toLowerCase())).size;
        if (
          !absQ.isInteger() ||
          serials.length !== absQ.toNumber() ||
          uniqueCount !== serials.length
        ) {
          throw new AdjustmentLineError(
            'serials_required',
            `Line ${n}: enter one serial number for each unit (${absQ.isInteger() ? absQ.toNumber() : absQ.toString()} needed).`,
          );
        }
      }
    } else if (hasSerials) {
      throw bad(`Line ${n}: this item has no serial numbers.`);
    }

    if (item.tracking === 'batch') {
      if (q.greaterThan(0) && line.batchId === undefined && line.batchNo === undefined) {
        throw new AdjustmentLineError('batch_required', `Line ${n}: choose or enter a batch.`);
      }
      if (q.lessThan(0) && line.batchId === undefined) {
        throw new AdjustmentLineError('batch_required', `Line ${n}: choose or enter a batch.`);
      }
    } else if (line.batchId !== undefined || line.batchNo !== undefined) {
      throw bad(`Line ${n}: this item has no batches.`);
    }
  }
}

export type AdjustmentPostingKey =
  | 'gain'
  | 'loss'
  | 'landed_cost'
  | 'opening_balance'
  | 'opening_from_expense'
  | 'opening_expense_credit'
  | 'opening_unbilled'
  | 'opening_unbilled_used';

export function postingKeysOf(
  reasonCode: StockAdjustmentReasonCode,
  line: { quantityDelta: string; openingCase: StockOpeningCase | null },
): AdjustmentPostingKey[] {
  switch (reasonCode) {
    case 'found':
      return ['gain'];
    case 'count_variance':
    case 'correction':
      return new Dec(line.quantityDelta).greaterThan(0) ? ['gain'] : ['loss'];
    case 'damage':
    case 'loss':
    case 'scrap':
      return ['loss'];
    case 'landed_cost':
      return ['landed_cost'];
    case 'opening_balance':
      switch (line.openingCase) {
        case null:
        case 'billed_before_books':
          return ['opening_balance'];
        case 'billed_expensed':
          return ['opening_from_expense', 'opening_expense_credit'];
        case 'unbilled':
          return ['opening_unbilled'];
        case 'unbilled_used':
          return ['opening_unbilled_used'];
      }
  }
}

export function needsManagement(totalValueNpr: string, limitNpr: string | null): boolean {
  if (limitNpr === null) return true;
  return new Dec(totalValueNpr).greaterThan(new Dec(limitNpr));
}
