import {
  CashFlowExportBodySchema,
  GlStatementQuerySchema,
  ProjectProfitabilityExportBodySchema,
  ProjectProfitabilityQuerySchema,
  type ProjectProfitabilityDto,
  type StatementDto,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { CashFlowService } from './cash-flow.service';
import { ProjectProfitabilityService } from './project-profitability.service';

@Controller('v1/gl')
export class CashFlowController {
  constructor(
    private readonly cashFlowService: CashFlowService,
    private readonly projectProfitabilityService: ProjectProfitabilityService,
  ) {}

  @Get('reports/cash-flow')
  @Can('gl.report.read')
  cashFlow(@Query() raw: unknown): Promise<StatementDto> {
    return this.cashFlowService.cashFlow(parseOr400(GlStatementQuerySchema, raw));
  }

  @Post('reports/cash-flow/export')
  @HttpCode(HttpStatus.OK)
  @Can('gl.report.read')
  exportCashFlow(@Body() raw: unknown): Promise<StatementDto> {
    return this.cashFlowService.exportCashFlow(parseOr400(CashFlowExportBodySchema, raw));
  }

  @Get('reports/project-profitability')
  @Can('gl.report.read')
  projectProfitability(@Query() raw: unknown): Promise<ProjectProfitabilityDto> {
    return this.projectProfitabilityService.report(
      parseOr400(ProjectProfitabilityQuerySchema, raw),
    );
  }

  @Post('reports/project-profitability/export')
  @HttpCode(HttpStatus.OK)
  @Can('gl.report.read')
  exportProjectProfitability(@Body() raw: unknown): Promise<ProjectProfitabilityDto> {
    return this.projectProfitabilityService.exportReport(
      parseOr400(ProjectProfitabilityExportBodySchema, raw),
    );
  }
}
