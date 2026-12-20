import { invoiceHolds, invoiceReminders, outbox, partyContacts } from '@bos/db';
import { and, asc, eq, sql } from 'drizzle-orm';

import { READ_ONLY, systemActor, withTx, type TxScope } from '../../../../platform/db/tx';
import type { Harness } from '../../../leads/test/harness';
import { LedgerService } from '../../../ledger/ledger.service';

export function createRemindersHelpers(getHarness: () => Harness, getFinance: () => string) {
  const ledger = new LedgerService();
  const system = systemActor('reminders-service-test');
  let nextSeq = 1;

  /** An issued NPR tax invoice of `total` for `customerId` in `scope`, with its debit open item (due 2026-12-01). */
  async function issuedInvoice(scope: TxScope, customerId: string, total: string): Promise<string> {
    const h = getHarness();
    return withTx(h.db, scope, system, async (tx) => {
      const inserted = await tx.execute<{ id: string }>(
        sql`INSERT INTO app.invoices
              (tenant_id, organization_id, kind, customer_party_id, manual_reason, currency, subtotal,
               discount_amount, taxable_vat_amount, tax_amount, total)
            VALUES (${scope.tenantId}, ${scope.organizationId}, 'tax_invoice', ${customerId}, 'One-off sale', 'NPR',
                    ${total}, 0, ${total}, 0, ${total})
            RETURNING id`,
      );
      const id = inserted.rows[0]?.id;
      if (id === undefined) throw new Error('invoice insert returned no row');
      const seq = nextSeq++;
      await tx.execute(
        sql`UPDATE app.invoices
               SET status = 'issued', number = ${`INV-2083/84-${String(seq).padStart(5, '0')}`}, seq = ${seq},
                   fiscal_year = '2083/84', issue_date = '2026-11-01', issue_date_bs = '2083-07-15',
                   due_date = '2026-12-01', fx_rate = 1, amount_npr = total,
                   seller_snapshot = '{"name": "Techrida Pvt. Ltd."}', buyer_snapshot = '{"name": "Acme"}',
                   content_hash = decode(repeat('ab', 32), 'hex'), issued_at = now()
             WHERE id = ${id}`,
      );
      await ledger.openItem(tx, scope, system, {
        side: 'receivable',
        direction: 'debit',
        partyId: customerId,
        sourceType: 'tax_invoice',
        sourceId: id,
        currency: 'NPR',
        amount: total,
        amountNpr: total,
        fxRate: '1',
        accountingDate: '2026-11-01',
        documentDate: '2026-11-01',
        dueDate: '2026-12-01',
      });
      return id;
    });
  }

  /** A new settings row version for `key` in entity A. */
  const setSetting = (key: string, value: unknown) => {
    const h = getHarness();
    return withTx(h.db, h.scopeA, system, (tx) =>
      tx.execute(
        sql`INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
            SELECT ${h.tenantId}::uuid, ${h.scopeA.organizationId}::uuid, ${key}, coalesce(max(version), 0) + 1,
                   ${JSON.stringify(value)}::jsonb
              FROM app.settings
             WHERE tenant_id = ${h.tenantId}::uuid AND organization_id = ${h.scopeA.organizationId}::uuid
               AND key = ${key}`,
      ),
    );
  };

  const billingContact = (customerId: string, name: string, email: string, extra = {}) => {
    const h = getHarness();
    return withTx(h.db, h.scopeA, system, (tx) =>
      tx.insert(partyContacts).values({
        tenantId: h.tenantId,
        partyId: customerId,
        fullName: name,
        emailNorm: email,
        receivesBilling: true,
        ...extra,
      }),
    );
  };

  const openHold = (invoiceId: string) => {
    const h = getHarness();
    return withTx(h.db, h.scopeA, system, (tx) =>
      tx.insert(invoiceHolds).values({
        tenantId: h.tenantId,
        organizationId: h.scopeA.organizationId,
        invoiceId,
        kind: 'dispute',
        reason: 'Wrong quantity',
        openedBy: getFinance(),
      }),
    );
  };

  const optOut = (customerId: string) => {
    const h = getHarness();
    return withTx(h.db, h.scopeA, system, (tx) =>
      tx.execute(
        sql`UPDATE app.customers SET reminders_opt_out = true, reminders_opt_out_reason = 'Pays by standing order'
             WHERE id = ${customerId}`,
      ),
    );
  };

  const remindersOf = (invoiceId: string) => {
    const h = getHarness();
    return withTx(
      h.db,
      h.scopeA,
      system,
      (tx) =>
        tx
          .select()
          .from(invoiceReminders)
          .where(
            and(
              eq(invoiceReminders.tenantId, h.tenantId),
              eq(invoiceReminders.invoiceId, invoiceId),
            ),
          )
          .orderBy(asc(invoiceReminders.dueOn), asc(invoiceReminders.stepKey)),
      READ_ONLY,
    );
  };

  const mailsTo = (email: string) => {
    const h = getHarness();
    return withTx(
      h.db,
      h.scopeA,
      system,
      (tx) =>
        tx
          .select()
          .from(outbox)
          .where(
            and(
              eq(outbox.tenantId, h.tenantId),
              eq(outbox.template, 'invoice.reminder'),
              eq(outbox.toEmail, email),
            ),
          ),
      READ_ONLY,
    );
  };

  return {
    ledger,
    system,
    issuedInvoice,
    setSetting,
    billingContact,
    openHold,
    optOut,
    remindersOf,
    mailsTo,
  };
}
