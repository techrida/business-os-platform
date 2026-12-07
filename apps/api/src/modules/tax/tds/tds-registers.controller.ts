// HTTP routes of the two TDS registers (P7 unit F20): tax deducted from vendors on approved bills, and tax withheld
// by customers on verified receipts, for one date range. Thin on purpose: parse the query, then call
// TdsRegistersService. The GETs only read; the CSV export is a POST because it writes an audit row.
import { TdsRegisterQuerySchema, type TdsRegister, type TdsRegisterDto } from '@bos/contracts';
import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';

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
    return this.registers.register('deducted', readQuery(query));
  }

  /** 200 with the receipts' TDS in the range, by received date. 400 bad range. */
  @Get('withheld')
  @Can('tax.register.read')
  withheld(@Query() query: unknown): Promise<TdsRegisterDto> {
    return this.registers.register('withheld', readQuery(query));
  }

  /** 200 with the bills' register for a CSV; writes tax.tds_register.exported. 400 bad range. */
  @Post('deducted/export')
  @HttpCode(200)
  @Can('tax.register.read')
  exportDeducted(@Body() body: unknown): Promise<TdsRegisterDto> {
    return this.exportOf('deducted', body);
  }

  /** 200 with the receipts' register for a CSV; writes tax.tds_register.exported. 400 bad range. */
  @Post('withheld/export')
  @HttpCode(200)
  @Can('tax.register.read')
  exportWithheld(@Body() body: unknown): Promise<TdsRegisterDto> {
    return this.exportOf('withheld', body);
  }

  private exportOf(register: TdsRegister, body: unknown): Promise<TdsRegisterDto> {
    return this.registers.export(register, parseOr400(TdsRegisterQuerySchema, body ?? {}));
  }
}

/** A GET never writes, so `export=1` there is refused rather than silently read without its audit row. */
function readQuery(query: unknown) {
  const parsed = parseOr400(TdsRegisterQuerySchema, query);
  if (parsed.export !== undefined)
    throw new BadRequestException('Export with POST /v1/tax/tds/<register>/export.');
  return parsed;
}
