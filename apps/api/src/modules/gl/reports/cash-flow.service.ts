import type { CashFlowExportBody, GlStatementQuery, StatementDto } from '@bos/contracts';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import { StatementsService } from './statements.service';

@Injectable()
export class CashFlowService {
  constructor(
    @Inject(DB) _db: Db,
    _caller: GlJournalsCaller,
    private readonly statements: StatementsService,
  ) {}

  cashFlow(query: GlStatementQuery): Promise<StatementDto> {
    if (
      query.projectId !== undefined ||
      query.costCenterId !== undefined ||
      query.departmentId !== undefined
    ) {
      return Promise.reject(
        new BadRequestException({
          code: 'bad_request',
          message: 'The cash flow has no project, cost centre or department filter',
        }),
      );
    }
    return this.statements.rangeStatement('cash_flow', query, {});
  }

  async exportCashFlow(body: CashFlowExportBody): Promise<StatementDto> {
    const dto = await this.cashFlow(body);
    await this.statements.recordExport('cash_flow', dto.layoutId, {
      from: body.from,
      to: body.to,
    });
    return dto;
  }
}
