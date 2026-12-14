import {
  ListExpenseHandoffsQuerySchema,
  type ExpenseHandoffDto,
} from '@bos/contracts';
import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../../platform/authz/decorators';
import { setTotalCount } from '../../../platform/list/total-count';
import { parseOr400 } from '../../approvals/approvals.controller';
import { ExpenseHandoffsService } from './expense-handoffs.service';

@Controller('v1/expenses/handoffs')
export class ExpenseHandoffsController {
  constructor(private readonly handoffs: ExpenseHandoffsService) {}

  @Get()
  @Can('expense.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ExpenseHandoffDto[]> {
    const parsed = parseOr400(ListExpenseHandoffsQuerySchema, query);
    const { items, total } = await this.handoffs.list(parsed);
    setTotalCount(res, total);
    return items;
  }
}
