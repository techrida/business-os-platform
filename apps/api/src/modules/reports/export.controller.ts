// `GET /v1/reports/:key/export.csv` (unit C04): the same report the screen shows, as a CSV download. Any
// signed-in caller may ask; the service answers 403 without the report's permission or `reports.export`, and
// 404 for a key that is not a report the hub runs.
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
    const filters = parseOr400(ReportFiltersSchema, raw);
    const { filename, csv } = await this.reports.exportCsv(key, filters);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return csv;
  }
}
