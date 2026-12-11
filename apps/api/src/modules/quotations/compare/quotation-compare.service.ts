import type { QuotationCompareDto, QuotationCompareQuery } from '@bos/contracts';
import { BadRequestException, Injectable } from '@nestjs/common';

import { DraftingService } from '../drafting/drafting.service';
import { ReferenceService } from '../reference/reference.service';
import { compareVersions, type PaymentTermNames } from './quotation-compare';

const SAME_VERSION = {
  code: 'same_version',
  message: 'Choose two different revisions to compare.',
} as const;

@Injectable()
export class QuotationCompareService {
  constructor(
    private readonly drafting: DraftingService,
    private readonly reference: ReferenceService,
  ) {}

  /**
   * What differs between two revisions of one quotation. Equal ids are refused before anything is read; a 403 or
   * 404 from the version read goes out unchanged. Both reads reuse DraftingService.getVersion, so the read scope
   * and the cost filter stay in one place.
   */
  async compare(
    quotationId: string,
    query: QuotationCompareQuery,
  ): Promise<QuotationCompareDto> {
    if (query.from.toLowerCase() === query.to.toLowerCase()) {
      throw new BadRequestException(SAME_VERSION);
    }
    const [from, to] = await Promise.all([
      this.drafting.getVersion(quotationId, query.from),
      this.drafting.getVersion(quotationId, query.to),
    ]);
    let paymentTermNames: PaymentTermNames = new Map();
    if (from.paymentTermId !== null || to.paymentTermId !== null) {
      paymentTermNames = new Map(
        (await this.reference.listPaymentTerms()).map((term) => [term.id, term.label]),
      );
    }
    return compareVersions(from, to, paymentTermNames);
  }
}
