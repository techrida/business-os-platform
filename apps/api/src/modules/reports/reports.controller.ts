// The reports hub routes. Any signed-in person may ask; the list holds only what they may open, and one report
// answers 403 without its permission and 404 for a key that is not a report the hub runs.
import { type ReportListItem, type ReportResult, ReportFiltersSchema } from '@bos/contracts';
import { Controller, Get, Param, Query } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { parseOr400 } from '../approvals/approvals.controller';
import { ReportsService } from './reports.service';

@Controller('v1/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  /** 200 with the entries the caller may open, ordered by group, then title. */
  @Get()
  @AnyAuthenticated()
  list(): ReportListItem[] {
    return this.reports.list();
  }

  /** 200 with the report's table and series. 400 bad filters or grouping, 403 no permission, 404 unknown key. */
  @Get(':key')
  @AnyAuthenticated()
  get(@Param('key') key: string, @Query() raw: unknown): Promise<ReportResult> {
    return this.reports.get(key, parseOr400(ReportFiltersSchema, raw));
  }
}
