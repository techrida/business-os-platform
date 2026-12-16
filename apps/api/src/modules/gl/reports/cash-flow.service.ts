import type { CashFlowExportBody, GlStatementQuery, StatementDto } from '@bos/contracts';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';

import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import { StatementsService } from './statements.service';

const invalidRange = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'The end date must be on or after the start date',
  });

const invalidCompare = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'Give both comparison dates or neither',
  });

@Injectable()
export class CashFlowService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlJournalsCaller,
    private readonly statements: StatementsService,
  ) {}

  async cashFlow(query: GlStatementQuery): Promise<StatementDto> {
    if (
      query.projectId !== undefined ||
      query.costCenterId !== undefined ||
      query.departmentId !== undefined
    ) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The cash flow has no project, cost centre or department filter',
      });
    }
    if (query.from > query.to) throw invalidRange();

    const hasCompareFrom = query.compareFrom !== undefined;
    const hasCompareTo = query.compareTo !== undefined;
    if (hasCompareFrom !== hasCompareTo) throw invalidCompare();
    if (hasCompareFrom && hasCompareTo && query.compareFrom! > query.compareTo!) {
      throw invalidRange();
    }

    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await this.statements.compute(tx, scope, {
          kind: 'cash_flow',
          range: { from: query.from, to: query.to },
          compare:
            query.compareFrom && query.compareTo
              ? { from: query.compareFrom, to: query.compareTo }
              : null,
          dims: {},
        }),
      READ_ONLY,
    );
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
