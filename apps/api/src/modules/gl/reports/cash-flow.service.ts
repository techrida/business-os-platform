import type { CashFlowExportBody, StatementDto, StatementQuery } from '@bos/contracts';
import { Injectable } from '@nestjs/common';

@Injectable()
export class CashFlowService {
  async cashFlow(_query: StatementQuery): Promise<StatementDto> {
    throw new Error('Cash flow report is not implemented yet');
  }

  async exportCashFlow(_body: CashFlowExportBody): Promise<StatementDto> {
    throw new Error('Cash flow export is not implemented yet');
  }
}
