import type { RecordActivityRow, VendorHistoryRow } from '@bos/contracts';
import { ListVendorHistoryQuerySchema } from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { VendorHistoryService } from './vendor-history.service';

@Controller('v1/vendors')
export class VendorHistoryController {
  constructor(private readonly history: VendorHistoryService) {}

  @Get(':id/history')
  @Can('vendor.read')
  list(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<VendorHistoryRow[]> {
    return this.history.list(id, parseOr400(ListVendorHistoryQuerySchema, query));
  }

  @Get(':id/activity')
  @Can('vendor.read')
  activity(@Param('id', ParseUUIDPipe) id: string): Promise<RecordActivityRow[]> {
    return this.history.activity(id);
  }
}
