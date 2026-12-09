// Default SERIAL_REGISTER_PORT adapter (P7 S00): refuses every call until S24 binds the real serial register.
import { ConflictException, Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import type {
  SerialChangeInput,
  SerialEnterInput,
  SerialPlace,
  SerialRegisterPort,
  SerialUnit,
} from './serial-register.port';

function notAvailable(): ConflictException {
  return new ConflictException({
    code: 'serial_not_available',
    message: 'Serial numbers are not available yet.',
  });
}

@Injectable()
export class NoopSerialRegisterAdapter implements SerialRegisterPort {
  enter(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: SerialEnterInput,
  ): Promise<SerialUnit[]> {
    return Promise.reject(notAvailable());
  }

  change(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: SerialChangeInput,
  ): Promise<SerialUnit[]> {
    return Promise.reject(notAvailable());
  }

  lockUnits(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: { itemId: string; serialIds: string[]; at: SerialPlace | null },
  ): Promise<SerialUnit[]> {
    return Promise.reject(notAvailable());
  }

  adjustCost(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: { serialId: string; deltaNpr: string }[],
  ): Promise<void> {
    return Promise.reject(notAvailable());
  }
}
