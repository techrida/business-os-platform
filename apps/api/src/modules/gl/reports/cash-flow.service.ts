import type { CashFlowExportBody, GlStatementQuery, StatementDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import { StatementsService } from './statements.service';

@Injectable()
export class CashFlowService {
  constructor(@Inject(DB) _db: Db, _caller: GlJournalsCaller, _statements: StatementsService) {}

  cashFlow(_query: GlStatementQuery): Promise<StatementDto> {
    throw new Error('Cash flow report is not implemented yet');
  }

  exportCashFlow(_body: CashFlowExportBody): Promise<StatementDto> {
    throw new Error('Cash flow export is not implemented yet');
  }
}
