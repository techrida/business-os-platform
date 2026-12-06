// HTTP routes of the two TDS registers (P7 unit F20): tax deducted from vendors on approved bills, and tax withheld
// by customers on verified receipts, for one date range. Thin on purpose: parse the query, then call
// TdsRegistersService. `export=1` writes an audit row.
import { TdsRegisterQuerySchema, type TdsRegisterDto } from '@bos/contracts';
import { Controller, Get, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { TdsRegistersService } from './tds-registers.service';

@Controller('v1/tax/tds')
export class TdsRegistersController {
  constructor(private readonly registers: TdsRegistersService) {}

  /** 200 with the bills' TDS in the range, by invoice date. 400 bad range. */
  @Get('deducted')
  @Can('tax.register.read')
  deducted(@Query() query: unknown): Promise<TdsRegisterDto> {
    return this.registers.register('deducted', parseOr400(TdsRegisterQuerySchema, query));
  }

  /** 200 with the receipts' TDS in the range, by received date. 400 bad range. */
  @Get('withheld')
  @Can('tax.register.read')
  withheld(@Query() query: unknown): Promise<TdsRegisterDto> {
    return this.registers.register('withheld', parseOr400(TdsRegisterQuerySchema, query));
  }
}
