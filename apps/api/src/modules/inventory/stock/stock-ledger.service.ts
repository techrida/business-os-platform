// The single writer of the stock ledger (P7 unit S22; names/supply/api.md 4.5). Every stock movement, reservation and
// batch row is written here, inside the caller's transaction. Balances and cost pools follow by database trigger
// (0736). Locks are transaction advisory locks taken in STOCK_LOCK_ORDER: balance, serial, cost.
import { Inject, Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import { SERIAL_REGISTER_PORT, type SerialRegisterPort } from '../ports/serial-register.port';
import type {
  PostedMovement,
  StockBatchInput,
  StockCoverage,
  StockDocumentRef,
  StockInLine,
  StockMoveLine,
  StockOutLine,
  StockReleaseLine,
  StockReserveLine,
  StockRevalueLine,
} from './stock-ledger.types';

const notImplemented = (): Promise<never> => Promise.reject(new Error('not implemented'));

@Injectable()
export class StockLedgerService {
  constructor(@Inject(SERIAL_REGISTER_PORT) private readonly serials: SerialRegisterPort) {}

  ensureBatch(_tx: DbTransaction, _scope: TxScope, _itemId: string, _batch: StockBatchInput): Promise<string> {
    return notImplemented();
  }

  postIn(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _doc: StockDocumentRef,
    _lines: StockInLine[],
  ): Promise<PostedMovement[]> {
    return notImplemented();
  }

  postOut(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _doc: StockDocumentRef,
    _lines: StockOutLine[],
  ): Promise<PostedMovement[]> {
    return notImplemented();
  }

  move(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _doc: StockDocumentRef,
    _lines: StockMoveLine[],
  ): Promise<PostedMovement[]> {
    return notImplemented();
  }

  revalue(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _doc: StockDocumentRef,
    _lines: StockRevalueLine[],
  ): Promise<PostedMovement[]> {
    return notImplemented();
  }

  reserve(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _source: { sourceType: 'delivery_order'; sourceId: string },
    _lines: StockReserveLine[],
  ): Promise<void> {
    return notImplemented();
  }

  release(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _source: { sourceType: 'delivery_order'; sourceId: string },
    _lines: StockReleaseLine[],
  ): Promise<void> {
    return notImplemented();
  }

  coverage(_tx: DbTransaction, _scope: TxScope, _itemIds: string[]): Promise<StockCoverage[]> {
    return notImplemented();
  }
}
