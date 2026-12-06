// The invoices a customer says a payment is for (C18, US-305): a hint shown to Finance on the allocate panel, never an
// allocation. Written once in the payment submit transaction (0870_payment_intended_invoices).
import { invoices, paymentIntendedInvoices, payments } from '@bos/db';
import { BadRequestException } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';

/**
 * Stores `invoiceIds` (deduplicated) against the payment. Every id must be an issued tax invoice or debit note of the
 * customer, in the scope's entity and the payment's currency, with an open amount above zero; otherwise 400
 * `intended_invoice_not_found` naming the refused ids, and nothing is written.
 */
export async function saveIntendedInvoices(
  tx: DbTransaction,
  scope: TxScope,
  input: { paymentId: string; customerPartyId: string; invoiceIds: readonly string[] },
): Promise<void> {
  // Postgres returns a uuid in lower case; compare in the same case so an upper-case id is not refused.
  const ids = [...new Set(input.invoiceIds.map((id) => id.toLowerCase()))];
  if (ids.length === 0) return;
  const [payment] = await tx
    .select({ currency: payments.currency })
    .from(payments)
    .where(
      and(
        eq(payments.tenantId, scope.tenantId),
        eq(payments.organizationId, scope.organizationId),
        eq(payments.id, input.paymentId),
      ),
    );
  if (payment === undefined) throw new Error('payment not found');
  const rows = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.tenantId, scope.tenantId),
        eq(invoices.organizationId, scope.organizationId),
        inArray(invoices.id, ids),
        eq(invoices.customerPartyId, input.customerPartyId),
        eq(invoices.status, 'issued'),
        inArray(invoices.kind, ['tax_invoice', 'debit_note']),
        eq(invoices.currency, payment.currency),
        sql`EXISTS (
          SELECT 1 FROM app.open_item_balances b
           WHERE b.tenant_id = ${invoices.tenantId} AND b.organization_id = ${invoices.organizationId}
             AND b.side = 'receivable' AND b.direction = 'debit'
             AND b.source_type = ${invoices.kind} AND b.source_id = ${invoices.id}
             AND b.open_amount > 0)`,
      ),
    );
  const accepted = new Set(rows.map((r) => r.id));
  const refused = ids.filter((id) => !accepted.has(id));
  if (refused.length > 0) {
    throw new BadRequestException({
      code: 'intended_invoice_not_found',
      message: 'An invoice you named was not found for this customer.',
      details: { invoiceIds: refused },
    });
  }
  await tx.insert(paymentIntendedInvoices).values(
    ids.map((invoiceId) => ({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      paymentId: input.paymentId,
      invoiceId,
    })),
  );
}

/** The payment's intended invoices with their numbers, ordered by number. */
export async function intendedInvoicesOf(
  tx: DbTransaction,
  scope: TxScope,
  paymentId: string,
): Promise<{ id: string; number: string }[]> {
  const rows = await tx
    .select({ id: invoices.id, number: invoices.number })
    .from(paymentIntendedInvoices)
    .innerJoin(
      invoices,
      and(
        eq(invoices.tenantId, paymentIntendedInvoices.tenantId),
        eq(invoices.organizationId, paymentIntendedInvoices.organizationId),
        eq(invoices.id, paymentIntendedInvoices.invoiceId),
      ),
    )
    .where(
      and(
        eq(paymentIntendedInvoices.tenantId, scope.tenantId),
        eq(paymentIntendedInvoices.organizationId, scope.organizationId),
        eq(paymentIntendedInvoices.paymentId, paymentId),
      ),
    )
    .orderBy(asc(invoices.number));
  return rows
    .map((r) => ({ id: r.id, number: r.number ?? '' }))
    .filter((r) => r.number !== '');
}
