import type { QuotationCompareDto, QuotationCompareQuery } from '@bos/contracts';
import { BadRequestException, Injectable } from '@nestjs/common';

import { DraftingService } from '../drafting/drafting.service';
import { ReferenceService } from '../reference/reference.service';
import { compareVersions } from './quotation-compare';

@Injectable()
export class QuotationCompareService {
  constructor(
    private readonly drafting: DraftingService,
    private readonly reference: ReferenceService,
  ) {}

  async compare(quotationId: string, query: QuotationCompareQuery): Promise<QuotationCompareDto> {
    if (query.from.toLowerCase() === query.to.toLowerCase()) {
      throw new BadRequestException({
        code: 'same_version',
        message: 'Choose two different revisions to compare.',
      });
    }
    // The existing reader enforces staff, record scope and omission of cost keys for each side.
    const [from, to] = await Promise.all([
      this.drafting.getVersion(quotationId, query.from),
      this.drafting.getVersion(quotationId, query.to),
    ]);
    const names =
      from.paymentTermId !== null || to.paymentTermId !== null
        ? new Map((await this.reference.listPaymentTerms()).map((term) => [term.id, term.label]))
        : new Map<string, string>();
    return compareVersions(from, to, names);
  }
}
