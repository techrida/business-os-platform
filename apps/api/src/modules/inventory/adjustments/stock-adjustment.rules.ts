// Pure rules for stock adjustments (unit S32): workflow spec, line validation, posting keys and management band.
import {
  STOCK_ADJUSTMENT_DOCUMENT_TYPE,
  type StockAdjustmentLineBody,
  type StockAdjustmentReasonCode,
  type StockAdjustmentSource,
  type StockOpeningCase,
} from '@bos/contracts';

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
        reason: 'Management approval because no limit is set in Settings or the adjustment is above it',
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

export function validateLines(
  _input: {
    reasonCode: StockAdjustmentReasonCode;
    source: StockAdjustmentSource;
    lines: readonly StockAdjustmentLineBody[];
  },
  _items: ReadonlyMap<string, RuleItem>,
): void {
  throw new Error('not implemented');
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
  _reasonCode: StockAdjustmentReasonCode,
  _line: { quantityDelta: string; openingCase: StockOpeningCase | null },
): AdjustmentPostingKey[] {
  throw new Error('not implemented');
}

export function needsManagement(_totalValueNpr: string, _limitNpr: string | null): boolean {
  throw new Error('not implemented');
}
