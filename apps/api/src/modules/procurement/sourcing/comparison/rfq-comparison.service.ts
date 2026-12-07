// RfqComparisonService (unit S05): the line comparison of an RFQ, read in one read-only transaction with the tenant
// and entity filter on every select (R-07), and computed by comparison.rules. Internal only, never a portal view.
import { CurrencySchema, type RfqComparisonView } from '@bos/contracts';
import {
  purchaseRequestLines,
  purchaseRequests,
  rfqs,
  scoped,
  vendorComparisonScores,
  vendorQuotationLines,
  vendorQuotations,
  vendors,
} from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';

import { DB, type Db } from '../../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../../platform/db/tx';
import { mayOpen } from '../../../approvals/context';
import { PurchaseRequestsCaller } from '../../requests/purchase-requests.caller';
import { buildComparison } from './comparison.rules';

@Injectable()
export class RfqComparisonService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PurchaseRequestsCaller,
  ) {}

  /** The comparison of RFQ `rfqId` in the caller's entity. 404 when it is not there. */
  async view(rfqId: string): Promise<RfqComparisonView> {
    const { scope, actor, principal } = this.caller.current();
    const showScores = mayOpen(principal, 'procurement.sourcing');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [rfq] = await tx
          .select({
            id: rfqs.id,
            number: rfqs.number,
            purchaseRequestId: rfqs.purchaseRequestId,
            recommendedQuotationId: rfqs.recommendedQuotationId,
          })
          .from(rfqs)
          .where(scoped(scope).where(rfqs, eq(rfqs.id, rfqId)));
        if (!rfq) throw new NotFoundException({ code: 'not_found', message: 'RFQ not found' });

        const [pr] = await tx
          .select({ fxRate: purchaseRequests.fxRate })
          .from(purchaseRequests)
          .where(
            scoped(scope).where(purchaseRequests, eq(purchaseRequests.id, rfq.purchaseRequestId)),
          );

        const prLines = await tx
          .select({
            id: purchaseRequestLines.id,
            lineNo: purchaseRequestLines.lineNo,
            description: purchaseRequestLines.description,
            uom: purchaseRequestLines.uom,
            quantity: purchaseRequestLines.quantity,
            estimatedUnitPrice: purchaseRequestLines.estimatedUnitPrice,
            estimatedAmount: purchaseRequestLines.estimatedAmount,
          })
          .from(purchaseRequestLines)
          .where(
            scoped(scope).where(
              purchaseRequestLines,
              eq(purchaseRequestLines.purchaseRequestId, rfq.purchaseRequestId),
            ),
          )
          .orderBy(asc(purchaseRequestLines.lineNo));

        const quotationRows = await tx
          .select({
            id: vendorQuotations.id,
            vendorId: vendorQuotations.vendorId,
            vendorName: vendors.legalName,
            currency: vendorQuotations.currency,
            fxRate: vendorQuotations.fxRate,
            subtotal: vendorQuotations.subtotal,
            totalNpr: vendorQuotations.totalNpr,
            deliveryDays: vendorQuotations.deliveryDays,
            warranty: vendorQuotations.warranty,
            terms: vendorQuotations.terms,
            revisionNo: vendorQuotations.revisionNo,
          })
          .from(vendorQuotations)
          .innerJoin(
            vendors,
            and(
              eq(vendors.tenantId, vendorQuotations.tenantId),
              eq(vendors.id, vendorQuotations.vendorId),
            ),
          )
          .where(
            scoped(scope).where(
              vendorQuotations,
              and(eq(vendorQuotations.rfqId, rfqId), isNull(vendorQuotations.supersededById)),
            ),
          );
        const quotations = quotationRows.map((q) => ({
          ...q,
          currency: CurrencySchema.parse(q.currency),
        }));

        const ids = quotations.map((q) => q.id);
        const quotationLines =
          ids.length === 0
            ? []
            : await tx
                .select({
                  vendorQuotationId: vendorQuotationLines.vendorQuotationId,
                  prLineId: vendorQuotationLines.prLineId,
                  quantity: vendorQuotationLines.quantity,
                  unitPrice: vendorQuotationLines.unitPrice,
                  gross: vendorQuotationLines.gross,
                })
                .from(vendorQuotationLines)
                .where(
                  scoped(scope).where(
                    vendorQuotationLines,
                    inArray(vendorQuotationLines.vendorQuotationId, ids),
                  ),
                );
        const scores =
          ids.length === 0 || !showScores
            ? []
            : await tx
                .select({
                  vendorQuotationId: vendorComparisonScores.vendorQuotationId,
                  score: vendorComparisonScores.score,
                })
                .from(vendorComparisonScores)
                .where(
                  scoped(scope).where(
                    vendorComparisonScores,
                    inArray(vendorComparisonScores.vendorQuotationId, ids),
                  ),
                );

        return buildComparison(
          { rfq, prFxRate: pr?.fxRate ?? null, prLines, quotations, quotationLines, scores },
          { showScores },
        );
      },
      READ_ONLY,
    );
  }
}
