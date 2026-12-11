import { QuotationCompareQuerySchema, type QuotationCompareDto } from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';

import { Can } from '../../../platform/authz/decorators';
import { parseOr400 } from '../../approvals/approvals.controller';
import { QuotationCompareService } from './quotation-compare.service';

@Controller('v1/quotations')
export class QuotationCompareController {
  constructor(private readonly compare: QuotationCompareService) {}

  /** 200 with what differs between two revisions. 400 same_version for equal ids; 404 as the version read. */
  @Get(':id/compare')
  @Can('quotation.read')
  get(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: unknown,
  ): Promise<QuotationCompareDto> {
    return this.compare.compare(id, parseOr400(QuotationCompareQuerySchema, query));
  }
}
