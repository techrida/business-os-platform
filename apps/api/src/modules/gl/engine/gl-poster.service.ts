// The poster (P7 unit F06): turns one posting event into one journal of the current generation, or one posting
// exception and a bell notice to Finance. The money command that wrote the event is never affected: the poster runs
// later, in its own transaction, in the worker.
import { Injectable } from '@nestjs/common';

import { TenantRunner } from '../../../platform/db/tenant-run';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { JournalBuilder } from './journal-builder';
import { PostingGateRegistry } from './posting-gate.registry';
import { PostingLoaderRegistry } from './posting-loader.registry';

@Injectable()
export class GlPosterService {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly builder: JournalBuilder,
    private readonly loaders: PostingLoaderRegistry,
    private readonly gates: PostingGateRegistry,
    private readonly numbering: NumberingService,
    private readonly notify: NotifyService,
  ) {}

  postOne(_scope: TxScope, _postingEventId: string): Promise<'posted' | 'exception' | 'skipped'> {
    throw new Error('not implemented');
  }

  /** Events of the entity with no journal in the current generation and no open gate. Used by F08 and F21. */
  unpostedCount(
    _tx: DbTransaction,
    _scope: TxScope,
    _range?: { from: string; to: string },
  ): Promise<number> {
    throw new Error('not implemented');
  }
}
