import type { StockTransferStatus, StockTransferView } from '@bos/contracts';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const STOCK_TRANSFER_SERIES = 'TRF';
export const STOCK_TRANSFER_AUDIT_ENTITY = 'stock_transfers';
export type LocationKind = 'storage' | 'quarantine' | 'transit';

export function notFound(what: 'Transfer' | 'Warehouse' | 'Location' | 'Item'): NotFoundException {
  return new NotFoundException({ code: 'not_found', message: `${what} not found` });
}

export function invalidTransition(message: string): ConflictException {
  return new ConflictException({ code: 'invalid_transition', message });
}

export function unprocessable(message: string): UnprocessableEntityException {
  return new UnprocessableEntityException({ code: 'unprocessable', message });
}

export function transferCan(
  status: StockTransferStatus,
  mayMove: boolean,
): StockTransferView['can'] {
  const draft = mayMove && status === 'draft';
  return {
    edit: draft,
    dispatch: draft,
    receive: mayMove && status === 'dispatched',
    cancel: draft,
  };
}

/** The message when a from location may not be used, or null when it may. */
export function fromLocationProblem(input: {
  kind: LocationKind;
  locationWarehouseId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  fromWarehouseCode: string;
}): string | null {
  if (input.locationWarehouseId !== input.fromWarehouseId || input.kind === 'transit') {
    return `Choose a from location in ${input.fromWarehouseCode}.`;
  }
  if (input.fromWarehouseId !== input.toWarehouseId && input.kind !== 'storage') {
    return 'Stock in quarantine moves only inside its warehouse.';
  }
  return null;
}

/** The message when a to location may not be used, or null when it may. */
export function toLocationProblem(input: {
  kind: LocationKind;
  locationWarehouseId: string;
  toWarehouseId: string;
  toWarehouseCode: string;
}): string | null {
  if (input.locationWarehouseId !== input.toWarehouseId || input.kind === 'transit') {
    return `Choose a to location in ${input.toWarehouseCode}.`;
  }
  return null;
}
