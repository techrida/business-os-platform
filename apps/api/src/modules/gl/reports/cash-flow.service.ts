import type { CashFlowExportBody, StatementDto, StatementQuery } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import { StatementsService } from './statements.service';

@Injectable()
export class CashFlowService {
  constructor(@Inject(DB) _db: Db, _caller: GlJournalsCaller, _statements: StatementsService) {}

  async cashFlow(_query: StatementQuery): Promise<StatementDto> {
    throw new Error('Cash flow report is not implemented yet');
  }

  async exportCashFlow(_body: CashFlowExportBody): Promise<StatementDto> {
    throw new Error('Cash flow export is not implemented yet');
  }
}
