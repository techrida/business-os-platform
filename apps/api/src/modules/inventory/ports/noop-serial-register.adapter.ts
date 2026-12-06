// Default SERIAL_REGISTER_PORT adapter (P7 S00): refuses every call until S24 binds the real serial register.
import { Injectable } from '@nestjs/common';

import type { Actor, DbTransaction, TxScope } from '../../../platform/db/tx';
import type {
  SerialChangeInput,
  SerialEnterInput,
  SerialRegisterPort,
  SerialUnit,
} from './serial-register.port';

@Injectable()
export class NoopSerialRegisterAdapter implements SerialRegisterPort {
  enter(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: SerialEnterInput,
  ): Promise<SerialUnit[]> {
    return Promise.reject(new Error('not implemented'));
  }

  change(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: SerialChangeInput,
  ): Promise<SerialUnit[]> {
    return Promise.reject(new Error('not implemented'));
  }

  adjustCost(
    _tx: DbTransaction,
    _scope: TxScope,
    _actor: Actor,
    _input: { serialId: string; deltaNpr: string }[],
  ): Promise<void> {
    return Promise.reject(new Error('not implemented'));
  }
}
