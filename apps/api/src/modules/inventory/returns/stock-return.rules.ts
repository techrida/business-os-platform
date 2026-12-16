// Pure rules of stock returns (P7 unit S34; names/supply/api.md 2.7, 3.17): errors, the value that comes back
// and the decisions allowed on a return line and a return.
import type { StockReturnView } from '@bos/contracts';
import { Dec, roundMoney } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { vendorReturnCan } from './vendor/vendor-return.rules';

export const CUSTOMER_RETURN_SERIES = 'RMA';
export const STOCK_RETURN_AUDIT_ENTITY = 'stock_returns';
export const OVER_RETURN_MESSAGE = 'The return is more than the quantity that was moved';

export function notFound(
  what:
    | 'Return'
    | 'Delivery order'
    | 'Delivery line'
    | 'Return line'
    | 'Location'
    | 'Credit note'
    | 'Purchase order'
    | 'Receipt'
    | 'Receipt line'
    | 'Replacement receipt',
): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: `${what} not found` });
}

export function invalidTransition(message: string): ConflictException {
  return new ConflictException({ code: 'invalid_transition', message });
}

export function badRequest(message: string): BadRequestException {
  return new BadRequestException({ code: 'bad_request', message });
}

export function overReturn(): UnprocessableEntityException {
  return new UnprocessableEntityException({ code: 'over_return', message: OVER_RETURN_MESSAGE });
}

export interface ReturnValueInput {
  tracking: 'none' | 'serial' | 'batch';
  /** This return line's quantity. */
  quantity: string;
  /** The delivery line's quantity and the cost it took out (delivery_order_lines.cost_npr). */
  deliveredQuantity: string;
  deliveredCostNpr: string;
  /** Quantity and value already received back on this delivery line by other customer returns. */
  returnedQuantity: string;
  returnedValueNpr: string;
  /** Serial items: the cost of each returned unit (stock_serials.cost_npr). */
  serialCosts: readonly string[];
}
/** The value that comes back into stock for one return line, 2 places. */
export function returnLineValue(input: ReturnValueInput): string {
  if (input.tracking === 'serial') {
    return input.serialCosts.reduce((sum, cost) => sum.plus(new Dec(cost)), new Dec(0)).toFixed(2);
  }
  const returned = new Dec(input.returnedQuantity);
  const quantity = new Dec(input.quantity);
  if (returned.plus(quantity).equals(new Dec(input.deliveredQuantity))) {
    return Dec.max(
      0,
      new Dec(input.deliveredCostNpr).minus(new Dec(input.returnedValueNpr)),
    ).toFixed(2);
  }
  return roundMoney(
    new Dec(input.deliveredCostNpr).times(quantity).div(new Dec(input.deliveredQuantity)),
  ).toFixed(2);
}

export interface LineDecisionState {
  disposition: 'restock' | 'scrap' | 'return_to_vendor' | null;
  dispositionDocumentId: string | null;
  dispositionAt: Date | null;
  /** Status of the scrap adjustment when disposition is scrap; else null. */
  adjustmentStatus: 'draft' | 'pending_approval' | 'approved' | 'rejected' | 'discarded' | null;
}
/** 'open' = may be decided; 'decided' = done or waiting elsewhere; 'scrap_open' = its adjustment is still open. */
export function lineDecision(state: LineDecisionState): 'open' | 'decided' | 'scrap_open' {
  if (state.dispositionAt !== null) return 'decided';
  if (state.disposition === null) return 'open';
  if (state.disposition === 'return_to_vendor' && state.dispositionDocumentId === null)
    return 'open';
  if (
    state.disposition === 'scrap' &&
    (state.adjustmentStatus === 'rejected' || state.adjustmentStatus === 'discarded')
  ) {
    return 'open';
  }
  if (
    state.disposition === 'scrap' &&
    (state.adjustmentStatus === 'draft' || state.adjustmentStatus === 'pending_approval')
  ) {
    return 'scrap_open';
  }
  return 'decided';
}

export function customerReturnCan(
  view: Pick<StockReturnView, 'kind' | 'status' | 'creditDocumentId'>,
  lines: readonly LineDecisionState[],
  grants: { manage: boolean; move: boolean },
): StockReturnView['can'] {
  if (view.kind === 'vendor') {
    return vendorReturnCan(view, grants);
  }
  return {
    authorise: grants.manage && view.status === 'draft',
    cancel: grants.manage && (view.status === 'draft' || view.status === 'authorised'),
    receive: grants.move && view.status === 'authorised',
    dispose:
      grants.move && view.status === 'received' && lines.some((l) => lineDecision(l) !== 'decided'),
    linkCredit:
      grants.manage &&
      ['authorised', 'received', 'closed'].includes(view.status) &&
      view.creditDocumentId === null,
    dispatch: false,
    settle: false,
  };
}
