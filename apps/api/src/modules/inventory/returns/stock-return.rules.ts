// Pure rules of stock returns (P7 unit S34; names/supply/api.md 2.7, 3.17): errors, the value that comes back
// and the decisions allowed on a return line and a return.
import type { StockReturnView } from '@bos/contracts';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export const CUSTOMER_RETURN_SERIES = 'RMA';
export const STOCK_RETURN_AUDIT_ENTITY = 'stock_returns';
export const OVER_RETURN_MESSAGE = 'The return is more than the quantity that was moved';

export function notFound(
  what: 'Return' | 'Delivery order' | 'Delivery line' | 'Return line' | 'Location' | 'Credit note',
): NotFoundException {
  throw new Error('not implemented');
}

export function invalidTransition(message: string): ConflictException {
  throw new Error('not implemented');
}

export function badRequest(message: string): BadRequestException {
  throw new Error('not implemented');
}

export function overReturn(): UnprocessableEntityException {
  throw new Error('not implemented');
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
  void input;
  throw new Error('not implemented');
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
  void state;
  throw new Error('not implemented');
}

export function customerReturnCan(
  view: Pick<StockReturnView, 'kind' | 'status' | 'creditDocumentId'>,
  lines: readonly LineDecisionState[],
  grants: { manage: boolean; move: boolean },
): StockReturnView['can'] {
  void view;
  void lines;
  void grants;
  throw new Error('not implemented');
}
