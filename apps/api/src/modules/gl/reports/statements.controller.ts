import {
  BalanceSheetExportBodySchema,
  BalanceSheetQuerySchema,
  CreateReportLayoutBodySchema,
  GlStatementExportBodySchema,
  GlStatementQuerySchema,
  ReportLayoutListQuerySchema,
  SaveReportLayoutBodySchema,
  VersionBodySchema,
  type ReportLayoutDetailDto,
  type ReportLayoutDto,
  type StatementDto,
} from '@bos/contracts';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { requireIdempotencyKey } from '../../customers/customers.types';
import { ReportLayoutsService } from './report-layouts.service';
import { StatementsService } from './statements.service';

@Controller('v1/gl')
export class StatementsController {
  constructor(
    private readonly statements: StatementsService,
    private readonly layouts: ReportLayoutsService,
  ) {}

  @Get('reports/profit-and-loss')
  @Can('gl.report.read')
  profitAndLoss(@Query() raw: unknown): Promise<StatementDto> {
    return this.statements.profitAndLoss(parseOr400(GlStatementQuerySchema, raw));
  }

  @Get('reports/balance-sheet')
  @Can('gl.report.read')
  balanceSheet(@Query() raw: unknown): Promise<StatementDto> {
    return this.statements.balanceSheet(parseOr400(BalanceSheetQuerySchema, raw));
  }

  @Post('reports/profit-and-loss/export')
  @HttpCode(HttpStatus.OK)
  @Can('gl.report.read')
  exportProfitAndLoss(@Body() raw: unknown): Promise<StatementDto> {
    return this.statements.exportProfitAndLoss(parseOr400(GlStatementExportBodySchema, raw));
  }

  @Post('reports/balance-sheet/export')
  @HttpCode(HttpStatus.OK)
  @Can('gl.report.read')
  exportBalanceSheet(@Body() raw: unknown): Promise<StatementDto> {
    return this.statements.exportBalanceSheet(parseOr400(BalanceSheetExportBodySchema, raw));
  }

  @Get('report-layouts')
  @Can('gl.report.read')
  listLayouts(@Query() raw: unknown): Promise<ReportLayoutDto[]> {
    return this.layouts.list(parseOr400(ReportLayoutListQuerySchema, raw));
  }

  @Get('report-layouts/:id')
  @Can('gl.report.read')
  getLayout(@Param('id', ParseUUIDPipe) id: string): Promise<ReportLayoutDetailDto> {
    return this.layouts.detail(id);
  }

  @Post('report-layouts')
  @HttpCode(HttpStatus.CREATED)
  @Can('settings.finance.write')
  createLayout(
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ReportLayoutDetailDto> {
    return this.layouts.create(
      parseOr400(CreateReportLayoutBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Put('report-layouts/:id')
  @Can('settings.finance.write')
  saveLayout(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ReportLayoutDetailDto> {
    return this.layouts.save(
      id,
      parseOr400(SaveReportLayoutBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }

  @Post('report-layouts/:id/activate')
  @Can('settings.finance.write')
  activateLayout(
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() raw: unknown,
  ): Promise<ReportLayoutDto> {
    return this.layouts.activate(
      id,
      parseOr400(VersionBodySchema, raw),
      requireIdempotencyKey(key),
    );
  }
}
