// HTTP routes of the payables aging, the due list and the vendor statement (P7 unit F12). Thin on purpose: parsing
// here, every rule in PayablesAgingService. `ap.read` opens the aging and the statement; the due list is open to any
// signed-in user because a person who may only request payments still needs it, and the service refuses a caller
// who holds neither permission.
import {
  type PayablesAgingDto,
  PayablesAgingQuerySchema,
  PayablesDueQuerySchema,
  type PayablesDueRowDto,
  VendorStatementQuerySchema,
  type VendorStatementDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';

import { AnyAuthenticated, Can } from '../../platform/authz/decorators';
import { setTotalCount } from '../../platform/list';
import { parseOr400 } from '../approvals/approvals.controller';
import { PayablesAgingService } from './aging.service';

@Controller('v1/payables')
export class PayablesAgingController {
  constructor(private readonly aging: PayablesAgingService) {}

  /** 200 with the aging per vendor and currency; `?export=1` also writes the export audit row. */
  @Get('aging')
  @Can('ap.read')
  report(@Query() raw: unknown): Promise<PayablesAgingDto> {
    return this.aging.aging(parseOr400(PayablesAgingQuerySchema, raw));
  }

  /**
   * 200 with the aging for a CSV; writes `payables.aging.exported`. A POST because a GET never writes (the F20 and GL
   * export precedent). 400 on a bad query or an as-of day after today.
   */
  @Post('aging/export')
  @HttpCode(200)
  @Can('ap.read')
  exportReport(@Body() raw: unknown): Promise<PayablesAgingDto> {
    return this.aging.exportAging(parseOr400(PayablesAgingQuerySchema, raw ?? {}));
  }

  /** 200 with one page of approved bills that still have an open balance, and `X-Total-Count` for every match. */
  @Get('due')
  @AnyAuthenticated()
  async due(
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PayablesDueRowDto[]> {
    const { rows, total } = await this.aging.due(parseOr400(PayablesDueQuerySchema, raw));
    setTotalCount(res, total);
    return rows;
  }

  /** 200 with the statement for a CSV; writes `payables.vendor_statement.exported`. A POST, as above. */
  @Post('vendors/:id/statement/export')
  @HttpCode(200)
  @Can('ap.read')
  exportStatement(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() raw: unknown,
  ): Promise<VendorStatementDto[]> {
    return this.aging.exportVendorStatement(
      id,
      parseOr400(VendorStatementQuerySchema, raw ?? {}),
    );
  }

  /** 200 with one statement per currency; 404 outside the entity or when the vendor has no account in it. */
  @Get('vendors/:id/statement')
  @Can('ap.read')
  statement(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() raw: unknown,
  ): Promise<VendorStatementDto[]> {
    return this.aging.vendorStatement(id, parseOr400(VendorStatementQuerySchema, raw));
  }
}
