import { type QuotationCompareDto } from '@bos/contracts';
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { Can } from '../../../platform/authz/decorators';
import { QuotationCompareService } from './quotation-compare.service';
@Controller('v1/quotations')
export class QuotationCompareController {
 constructor(private readonly compare: QuotationCompareService) {}
 @Get(':id/compare')
 @Can('quotation.read')
 get(@Param('id', ParseUUIDPipe) _id: string, @Query() _query: unknown): Promise<QuotationCompareDto> { throw new Error('not implemented'); }
}
