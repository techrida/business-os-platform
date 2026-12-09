// HTTP routes of leave balances (P7 unit H11): the derived balances, one employee's ledger and HR's adjustments.
// Reading needs leave.read (own or all); an adjustment needs leave.balance.adjust and an Idempotency-Key.
import {
  CreateLeaveAdjustmentBodySchema,
  ListLeaveBalanceEntriesQuerySchema,
  ListLeaveBalancesQuerySchema,
  type LeaveBalanceDto,
  type LeaveBalanceEntryDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { LeaveBalancesService } from './leave-balances.service';

@Controller('v1/leave')
export class LeaveBalancesController {
  constructor(private readonly balances: LeaveBalancesService) {}

  @Get('balances')
  @Can('leave.read')
  async list(
    @Query() query: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LeaveBalanceDto[]> {
    const { items, total } = await this.balances.list(
      parseOr400(ListLeaveBalancesQuerySchema, query),
    );
    setTotalCount(res, total);
    return items;
  }

  @Get('balances/:employeeId/entries')
  @Can('leave.read')
  entries(
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Query() query: unknown,
  ): Promise<LeaveBalanceEntryDto[]> {
    return this.balances.entries(employeeId, parseOr400(ListLeaveBalanceEntriesQuerySchema, query));
  }

  @Post('adjustments')
  @Can('leave.balance.adjust')
  adjust(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
  ): Promise<LeaveBalanceEntryDto> {
    const idempotencyKey = requireIdempotencyKey(key);
    return this.balances.adjust(parseOr400(CreateLeaveAdjustmentBodySchema, body), idempotencyKey);
  }
}
