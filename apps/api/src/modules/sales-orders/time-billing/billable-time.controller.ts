// HTTP route of the billable-time read (P7 C22): approved, billable hours of a T&M order's project with the rate
// each would bill at. `invoice.draft` is the gate; C23's Bill time dialog reads it.
import { BillableTimeQuerySchema, type BillableTimeDto } from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { BillableTimeService } from './billable-time.service';

@Controller('v1/projects')
export class BillableTimeController {
  constructor(private readonly billable: BillableTimeService) {}

  @Get(':id/billable-time')
  @Can('invoice.draft')
  read(@Param('id', ParseUUIDPipe) id: string, @Query() query: unknown): Promise<BillableTimeDto> {
    return this.billable.read(id, parseOr400(BillableTimeQuerySchema, query));
  }
}
