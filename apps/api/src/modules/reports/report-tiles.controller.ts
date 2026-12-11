// The executive tile route (US-132, unit C05): the tiles the caller may see, each with its figures.
import type { ReportTileDto } from '@bos/contracts';
import { Controller, Get } from '@nestjs/common';

import { AnyAuthenticated } from '../../platform/authz/decorators';
import { ReportsService } from './reports.service';

@Controller('v1/report-tiles')
export class ReportTilesController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @AnyAuthenticated()
  list(): Promise<ReportTileDto[]> {
    return this.reports.listTiles();
  }
}
