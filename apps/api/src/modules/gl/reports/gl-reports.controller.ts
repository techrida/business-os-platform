import {
  TrialBalanceExportBodySchema,
  TrialBalanceQuerySchema,
  type TrialBalanceDto,
} from '@bos/contracts';
import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { TrialBalanceService } from './trial-balance.service';

@Controller('v1/gl')
export class GlReportsController {
  constructor(private readonly trialBalanceService: TrialBalanceService) {}

  @Get('reports/trial-balance')
  @Can('gl.report.read')
  trialBalance(@Query() raw: unknown): Promise<TrialBalanceDto> {
    return this.trialBalanceService.trialBalance(parseOr400(TrialBalanceQuerySchema, raw));
  }

  @Post('reports/trial-balance/export')
  @HttpCode(200)
  @Can('gl.report.read')
  exportTrialBalance(@Body() raw: unknown): Promise<TrialBalanceDto> {
    return this.trialBalanceService.exportTrialBalance(
      parseOr400(TrialBalanceExportBodySchema, raw ?? {}),
    );
  }
}
