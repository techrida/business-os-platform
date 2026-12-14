import type { TieOutDto } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

import type { DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { TieOutRegistry } from '../engine/tie-out.registry';

@Injectable()
export class GlTieOutService {
  constructor(private readonly registry: TieOutRegistry) {}

  runAll(tx: DbTransaction, scope: TxScope, asOf: string): Promise<TieOutDto[]> {
    throw new Error('not implemented');
  }
}
