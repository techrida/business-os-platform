import {
  CreateCashAccountBodySchema,
  RetireCashAccountBodySchema,
  UpdateCashAccountBodySchema,
  type CashAccountDto,
} from '@bos/contracts';
import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';

import { Can } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { requireIdempotencyKey } from '../customers/customers.types';
import { CashAccountsService } from './cash-accounts.service';

@Controller('v1/cash-accounts')
export class CashAccountsController {
  constructor(private readonly accounts: CashAccountsService) {}

  @Get()
  @Can('bank.read')
  list(): Promise<CashAccountDto[]> {
    return this.accounts.list();
  }

  @Post()
  @Can('settings.finance.write')
  create(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CashAccountDto> {
    return this.accounts.create(
      parseOr400(CreateCashAccountBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Patch(':id')
  @Can('settings.finance.write')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CashAccountDto> {
    return this.accounts.update(
      id,
      parseOr400(UpdateCashAccountBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post(':id/retire')
  @Can('settings.finance.write')
  retire(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<CashAccountDto> {
    return this.accounts.retire(
      id,
      parseOr400(RetireCashAccountBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
