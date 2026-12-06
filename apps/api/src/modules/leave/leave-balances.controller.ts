// HTTP routes of leave balances (P7 unit H11): the derived balances, one employee's ledger and HR's adjustments.
// Reading needs leave.read (own or all); an adjustment needs leave.balance.adjust and an Idempotency-Key.
import { type LeaveBalanceDto, type LeaveBalanceEntryDto } from '@bos/contracts';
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
import { LeaveBalancesService } from './leave-balances.service';

@Controller('v1/leave')
export class LeaveBalancesController {
  constructor(private readonly balances: LeaveBalancesService) {}

  @Get('balances')
  @Can('leave.read')
  list(
    @Query() _query: unknown,
    @Res({ passthrough: true }) _res: Response,
  ): Promise<LeaveBalanceDto[]> {
    throw new Error('not implemented');
  }

  @Get('balances/:employeeId/entries')
  @Can('leave.read')
  entries(
    @Param('employeeId', ParseUUIDPipe) _employeeId: string,
    @Query() _query: unknown,
  ): Promise<LeaveBalanceEntryDto[]> {
    throw new Error('not implemented');
  }

  @Post('adjustments')
  @Can('leave.balance.adjust')
  adjust(
    @Headers('idempotency-key') _key: string | undefined,
    @Body() _body: unknown,
  ): Promise<LeaveBalanceEntryDto> {
    throw new Error('not implemented');
  }
}
