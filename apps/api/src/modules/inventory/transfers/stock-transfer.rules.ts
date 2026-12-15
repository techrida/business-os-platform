import type { StockTransferStatus, StockTransferView } from '@bos/contracts';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

export const STOCK_TRANSFER_SERIES = 'TRF';
export const STOCK_TRANSFER_AUDIT_ENTITY = 'stock_transfers';
export type LocationKind = 'storage' | 'quarantine' | 'transit';

export function notFound(_what: 'Transfer' | 'Warehouse' | 'Location' | 'Item'): NotFoundException {
  throw new Error('not implemented');
}

export function invalidTransition(_message: string): ConflictException {
  throw new Error('not implemented');
}

export function unprocessable(_message: string): UnprocessableEntityException {
  throw new Error('not implemented');
}

export function transferCan(
  _status: StockTransferStatus,
  _mayMove: boolean,
): StockTransferView['can'] {
  throw new Error('not implemented');
}

export function fromLocationProblem(_input: {
  kind: LocationKind;
  locationWarehouseId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  fromWarehouseCode: string;
}): string | null {
  throw new Error('not implemented');
}

export function toLocationProblem(_input: {
  kind: LocationKind;
  locationWarehouseId: string;
  toWarehouseId: string;
  toWarehouseCode: string;
}): string | null {
  throw new Error('not implemented');
}
