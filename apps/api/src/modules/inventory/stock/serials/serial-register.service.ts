// The serial register (P7 unit S24; names/supply/api.md 4.3): one stock_serials row per physical unit for life, a
// history line per status change, and the link between movements and the units they moved. Called only by
// StockLedgerService, always inside the caller's transaction.
import { Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../../platform/db/tx';
import type {
  SerialChangeInput,
  SerialEnterInput,
  SerialPlace,
  SerialRegisterPort,
  SerialUnit,
} from '../../ports/serial-register.port';

@Injectable()
export class SerialRegisterService implements SerialRegisterPort {
  enter(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: SerialEnterInput,
  ): Promise<SerialUnit[]> {
    throw new Error('not implemented');
  }

  change(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: SerialChangeInput,
  ): Promise<SerialUnit[]> {
    throw new Error('not implemented');
  }

  lockUnits(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: { itemId: string; serialIds: string[]; at: SerialPlace | null },
  ): Promise<SerialUnit[]> {
    throw new Error('not implemented');
  }

  adjustCost(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: { serialId: string; deltaNpr: string }[],
  ): Promise<void> {
    throw new Error('not implemented');
  }
}
