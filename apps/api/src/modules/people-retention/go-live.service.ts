import type { PeopleGoLiveDto } from '@bos/contracts';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import type { DbTransaction, TxScope } from '../../platform/db/tx';
import { RetentionService } from './retention.service';

export const PEOPLE_GO_LIVE_CLOCK = Symbol('PEOPLE_GO_LIVE_CLOCK');

@Injectable()
export class PeopleGoLiveService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly retention: RetentionService,
    @Optional() @Inject(PEOPLE_GO_LIVE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The checklist of the caller's entity. */
  get(): Promise<PeopleGoLiveDto> {
    const { scope, actor } = requestTx();
    const today = kathmanduDateString(this.clock());
    return withTx(this.db, scope, actor, (tx) => this.checklist(tx, scope, today), READ_ONLY);
  }

  /** The same for a given transaction and scope (tests, and X-U06 if it wants it). */
  async checklist(_tx: DbTransaction, _scope: TxScope, _today: string): Promise<PeopleGoLiveDto> {
    throw new Error('not implemented');
  }
}
