import type { QuotationCompareDto, QuotationCompareQuery } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import { DraftingService } from '../drafting/drafting.service';
import { ReferenceService } from '../reference/reference.service';
@Injectable()
export class QuotationCompareService {
  constructor(private readonly drafting: DraftingService, private readonly reference: ReferenceService) {}
  async compare(_quotationId: string, _query: QuotationCompareQuery): Promise<QuotationCompareDto> { throw new Error('not implemented'); }
}
