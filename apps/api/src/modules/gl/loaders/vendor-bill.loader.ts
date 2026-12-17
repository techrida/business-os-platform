// Loader of a vendor bill and the debit note its void writes (P7 unit F07). vendor_bill_posted reads the bill's
// own invoice_date; vendor_debit_note_issued reads the document_date of the matching vendor_debit_note open item
// against the bill it references. The body that builds the v2 event is not written yet; the date provider below
// is what the poster's sweep filters, orders and counts by.
import type { PostingEventV2 } from '@bos/contracts';
import { openItems, scoped, taxCodes, vendorBillLines, vendorBills } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type { PostingEventRow } from '../../ledger/ledger.service';
import type { PostingLoader } from '../engine/posting-loader.registry';
import { GlStockValuationService } from '../stock-valuation/gl-stock-valuation.service';
import { billComponentAmounts, type BillLineInput } from './bill-npr';
import { dateOf, money2, positive } from './loader-support';

@Injectable()
export class VendorBillPostingLoader implements PostingLoader {
  readonly eventTypes = ['vendor_bill_posted', 'vendor_debit_note_issued'] as const;

  constructor(private readonly stockValuation: GlStockValuationService) {}

  /** Posted: the bill's invoice_date. Debit note: its open item's document_date. NULL when either source is gone. */
  accountingDateSql(scope: TxScope): SQL {
    return sql`CASE pe.event
       WHEN 'vendor_bill_posted' THEN (SELECT b.invoice_date FROM app.vendor_bills b
         WHERE b.id = pe.source_id
           AND b.tenant_id = ${scope.tenantId} AND b.organization_id = ${scope.organizationId})
       WHEN 'vendor_debit_note_issued' THEN (SELECT oi.document_date FROM app.open_items oi
         JOIN app.vendor_bills b
           ON b.id = oi.source_id AND b.tenant_id = oi.tenant_id AND b.organization_id = oi.organization_id
         WHERE oi.source_type = 'vendor_debit_note' AND oi.source_id = pe.source_id
           AND oi.tenant_id = ${scope.tenantId} AND oi.organization_id = ${scope.organizationId})
     END`;
  }

  async load(
    tx: DbTransaction,
    scope: TxScope,
    event: PostingEventRow,
  ): Promise<PostingEventV2 | null> {
    const [bill] = await tx
      .select()
      .from(vendorBills)
      .where(scoped(scope).where(vendorBills, eq(vendorBills.id, event.sourceId)));
    if (!bill) return null;
    if (
      event.event === 'vendor_bill_posted' &&
      !['approved', 'partially_paid', 'paid', 'voided'].includes(bill.status)
    )
      return null;
    if (event.event === 'vendor_debit_note_issued' && bill.status !== 'voided') return null;
    if (bill.kind !== 'bill')
      throw new Error(`vendor bill ${bill.id} of kind ${bill.kind} has a ${event.event} event`);
    const itemType = event.event === 'vendor_bill_posted' ? 'vendor_bill' : 'vendor_debit_note';
    const [item] = await tx
      .select()
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(eq(openItems.sourceType, itemType), eq(openItems.sourceId, bill.id)),
        ),
      );
    if (!item || bill.fxRate === null || bill.payableTotalNpr === null) return null;
    const rows = await tx
      .select({
        lineId: vendorBillLines.id,
        accountId: vendorBillLines.accountId,
        projectId: vendorBillLines.projectId,
        costCenterId: vendorBillLines.costCenterId,
        taxCodeId: vendorBillLines.taxCodeId,
        withholdingCodeId: vendorBillLines.withholdingCodeId,
        net: vendorBillLines.netAmount,
        vat: vendorBillLines.vatAmount,
        tds: vendorBillLines.tdsAmount,
        creditable: taxCodes.creditable,
      })
      .from(vendorBillLines)
      .innerJoin(
        taxCodes,
        and(
          eq(taxCodes.tenantId, vendorBillLines.tenantId),
          eq(taxCodes.id, vendorBillLines.taxCodeId),
        ),
      )
      .where(scoped(scope).where(vendorBillLines, eq(vendorBillLines.vendorBillId, bill.id)))
      .orderBy(asc(vendorBillLines.lineNo));
    const lines: BillLineInput[] = rows.map((line) => ({ ...line }));
    const amounts = billComponentAmounts({
      currency: bill.currency,
      fxRate: bill.fxRate,
      payableTotalNpr: bill.payableTotalNpr,
      tdsTotal: bill.tdsTotal,
      lines,
    });
    const stockLineIds = new Set(await this.stockValuation.stockBillLineIds(tx, scope, bill.id));
    const components: PostingEventV2['components'] = [];
    for (const row of amounts) {
      const dims = {
        openItemId: item.id,
        taxCodeId: row.line.taxCodeId,
        ...(row.line.projectId ? { projectId: row.line.projectId } : {}),
        ...(row.line.costCenterId ? { costCenterId: row.line.costCenterId } : {}),
      };
      if (positive(row.expense)) {
        const isStockLine = stockLineIds.has(row.line.lineId);
        components.push({
          key: isStockLine ? 'grni_clearing' : 'expense',
          amount: money2(row.expense),
          amountNpr: money2(row.expenseNpr),
          ...(!isStockLine && row.line.accountId !== null
            ? { link: { ownerType: 'expense_account', ownerId: row.line.accountId } }
            : {}),
          dims,
          sourceMoney: {
            currency: bill.currency,
            fxRate: bill.fxRate,
            provenance: `${row.line.lineId}:expense`,
          },
        } as PostingEventV2['components'][number]);
      }
      if (positive(row.vatInput))
        components.push({
          key: 'vat_input',
          amount: money2(row.vatInput),
          amountNpr: money2(row.vatInputNpr),
          dims: { openItemId: item.id, taxCodeId: row.line.taxCodeId },
          sourceMoney: {
            currency: bill.currency,
            fxRate: bill.fxRate,
            provenance: `${row.line.lineId}:vat_input`,
          },
        } as PostingEventV2['components'][number]);
      if (positive(row.tds))
        components.push({
          key: 'tds',
          amount: money2(row.tds),
          amountNpr: money2(row.tdsNpr),
          dims: {
            openItemId: item.id,
            ...(row.line.withholdingCodeId
              ? { withholdingCodeId: row.line.withholdingCodeId }
              : {}),
          },
          sourceMoney: {
            currency: bill.currency,
            fxRate: bill.fxRate,
            provenance: `${row.line.lineId}:tds`,
          },
        } as PostingEventV2['components'][number]);
    }
    const documentDate =
      event.event === 'vendor_bill_posted' ? bill.invoiceDate : item.documentDate;
    return {
      eventType: event.event,
      sourceType: event.sourceType,
      sourceId: bill.id,
      accountingDate: dateOf(event, documentDate),
      documentDate,
      ...(bill.number === null ? {} : { documentNumber: bill.number }),
      currency: bill.currency,
      fxRate: bill.fxRate,
      fxSource: bill.fxSource,
      fxDate: bill.fxDate,
      party: { kind: 'vendor', id: bill.vendorId },
      components,
    };
  }
}
