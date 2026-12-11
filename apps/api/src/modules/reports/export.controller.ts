import { ReportFiltersSchema } from '@bos/contracts';
import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AnyAuthenticated } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { ReportsService } from './reports.service';

@Controller('v1/reports')
export class ReportsExportController {
  constructor(private readonly reports: ReportsService) {}
  @Get(':key/export.csv')
  @AnyAuthenticated()
  async export(
    @Param('key') key: string,
    @Query() raw: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const { filename, csv } = await this.reports.exportCsv(
      key,
      parseOr400(ReportFiltersSchema, raw),
    );
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return csv;
  }
}
