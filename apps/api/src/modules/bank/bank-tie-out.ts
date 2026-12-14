import { DB, type Db } from '../../platform/db/db.module';
import type { TieOutCheck } from '../gl/engine/tie-out.registry';
import { Inject, Injectable } from '@nestjs/common';

@Injectable()
export class BankTieOut {
  constructor(@Inject(DB) private readonly _db: Db) {}

  check(): TieOutCheck {
    return {
      key: 'T9',
      label: 'Bank and cash',
      run: async () => ({ left: '0.00', right: '0.00', explainedBy: null }),
    };
  }
}
