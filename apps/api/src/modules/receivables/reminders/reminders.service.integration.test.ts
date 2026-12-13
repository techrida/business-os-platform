// Integration test of the payment reminder log, the manual send and the email preview (unit C25, US-310) on a real
// Postgres (Testcontainers, needs Docker). Run with:
//   pnpm --filter @bos/api exec vitest run src/modules/receivables/reminders/reminders.service.integration.test.ts
//
// Real: migrations, every query as bos_app, withTx and withIdempotency, the audit trail, the RoleCache, NotifyService
// (outbox rows) and the pure can() on the acting principal (../../leads/test/harness.ts). Seeded directly: the issued
// invoice and its debit open item (as invoice issue writes them), contacts, holds and settings rows.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { InvoiceReminderDtoSchema, type SendReminderBody } from '@bos/contracts';
import {
  customerContacts,
  idpOrgs,
  invoiceHolds,
  invoiceReminders,
  outbox,
  userEntities,
  userRoles,
  users,
} from '@bos/db';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../platform/config/config';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { startHarness, WORKSPACE_URL, type Harness } from '../../leads/test/harness';
import { LedgerService } from '../../ledger/ledger.service';
import { RemindersService } from './reminders.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** 11:45 in Kathmandu on 2026-12-08. */
const NOW = new Date('2026-12-08T06:00:00Z');

let h: Harness;
let reminders: RemindersService;
let finance: string;
let sales: string;
const ledger = new LedgerService();
const system = systemActor('reminders-service-test');
let nextSeq = 1;

/** An issued NPR tax invoice of `total` for `customerId` in `scope`, with its debit open item (due 2026-12-01). */
async function issuedInvoice(scope: TxScope, customerId: string, total: string): Promise<string> {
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

/** A draft NPR tax invoice of `total` for `customerId`: no number, no open item, so it takes no reminder. */
async function draftInvoice(scope: TxScope, customerId: string, total: string): Promise<string> {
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
    return id;
  });
}

/** A new settings row version for `key` in entity A. */
const setSetting = (key: string, value: unknown) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx.execute(
      sql`INSERT INTO app.settings (tenant_id, organization_id, key, version, value)
          SELECT ${h.tenantId}::uuid, ${h.scopeA.organizationId}::uuid, ${key}, coalesce(max(version), 0) + 1,
                 ${JSON.stringify(value)}::jsonb
            FROM app.settings
           WHERE tenant_id = ${h.tenantId}::uuid AND organization_id = ${h.scopeA.organizationId}::uuid
             AND key = ${key}`,
    ),
  );

const billingContact = (customerId: string, name: string, email: string, extra = {}) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx.insert(customerContacts).values({
      tenantId: h.tenantId,
      customerId,
      fullName: name,
      emailNorm: email,
      receivesBilling: true,
      ...extra,
    }),
  );

const openHold = (invoiceId: string) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx.insert(invoiceHolds).values({
      tenantId: h.tenantId,
      organizationId: h.scopeA.organizationId,
      invoiceId,
      kind: 'dispute',
      reason: 'Wrong quantity',
      openedBy: finance,
    }),
  );

const optOut = (customerId: string) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx.execute(
      sql`UPDATE app.customers SET reminders_opt_out = true, reminders_opt_out_reason = 'Pays by standing order'
           WHERE id = ${customerId}`,
    ),
  );

const rowsOf = (invoiceId: string) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx
      .select()
      .from(invoiceReminders)
      .where(
        and(eq(invoiceReminders.tenantId, h.tenantId), eq(invoiceReminders.invoiceId, invoiceId)),
      ),
  );

const mailsTo = (email: string) =>
  withTx(h.db, h.scopeA, system, (tx) =>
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
  );

const send = (invoiceId: string, body: SendReminderBody = {}, key = randomUUID()) => {
  const { scope, actor } = h.caller.current();
  return reminders.send(scope, actor, invoiceId, body, key);
};

const list = (invoiceId: string) => {
  const { scope, actor } = h.caller.current();
  return reminders.list(scope, actor, invoiceId);
};

const codeOf = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ConflictException);
  return ((error as ConflictException).getResponse() as { code: string }).code;
};

async function portalUser(customerId: string, email: string, displayName: string | null) {
  await withTx(h.db, h.scopeA, system, async (tx) => {
    const [org] = await tx
      .select({ id: idpOrgs.id })
      .from(idpOrgs)
      .where(and(eq(idpOrgs.tenantId, h.tenantId), eq(idpOrgs.partyId, customerId)));
    if (!org) throw new Error('Missing customer portal organization');
    const id = randomUUID();
    await tx.insert(users).values({
      id,
      tenantId: h.tenantId,
      idpOrgId: org.id,
      zitadelUserId: randomUUID(),
      email,
      displayName,
      status: 'active',
    });
    await tx
      .insert(userRoles)
      .values({ tenantId: h.tenantId, userId: id, roleKey: 'customer_user' });
  });
}

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  const config = {
    WORKSPACE_PUBLIC_URL: WORKSPACE_URL,
    PORTAL_PUBLIC_URL: 'https://portal.example.test',
  } as unknown as CoreConfig;
  reminders = new RemindersService(
    h.db,
    h.authz as unknown as AuthzService,
    new AuditService(h.db),
    new NotifyService(h.db, config, {} as UserDirectory, {} as Queue),
    h.roleCache,
    config,
    () => NOW,
  );
  finance = await h.member({ roles: ['finance'], displayName: 'Bina Finance' });
  sales = await h.member({ roles: ['sales'], displayName: 'Sita Sales' });
});

afterAll(async () => {
  await h?.stop();
});

describe('payment reminders: the log and the manual send (C25)', () => {
  it('the log lists newest first', async () => {
    await setSetting('outbound.payment_reminders', true);
    const customer = await h.seedCustomer();
    await billingContact(customer, 'Lena Log', 'lena@log.test');
    const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
    await h.actAs(finance);
    const first = await send(invoice);
    const second = await send(invoice);
    const log = await list(invoice);
    expect(log.map((r) => InvoiceReminderDtoSchema.parse(r).id)).toEqual([second.id, first.id]);

    const customerB = await h.seedCustomer();
    const foreign = await issuedInvoice(h.scopeB, customerB, '500.00');
    await expect(list(foreign)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a manual reminder sends one email and replays', async () => {
    await setSetting('outbound.payment_reminders', true);
    const customer = await h.seedCustomer();
    await billingContact(customer, 'Riya Billing', 'riya@acme.test');
    const invoice = await issuedInvoice(h.scopeA, customer, '45200.00');
    await h.actAs(finance);
    const key = randomUUID();
    const dto = InvoiceReminderDtoSchema.parse(await send(invoice, {}, key));
    expect(dto).toMatchObject({
      stepKey: 'manual',
      dueOn: '2026-12-08',
      state: 'sent',
      skipReason: null,
      sentByName: 'Bina Finance',
      overrideReason: null,
      recipients: [{ name: 'Riya Billing', emailMasked: 'r***@acme.test' }],
    });
    const mails = await mailsTo('riya@acme.test');
    expect(mails).toHaveLength(1);
    expect(mails[0]?.dedupeKey).toBe(`invoice.reminder.manual:${dto.id}:riya@acme.test`);
    const [row] = await rowsOf(invoice);
    expect(row?.outboxId).toBe(mails[0]?.id);

    expect(await send(invoice, {}, key)).toEqual(dto);
    expect(await mailsTo('riya@acme.test')).toHaveLength(1);
    expect(await rowsOf(invoice)).toHaveLength(1);
  });

  it('must not send while switched off', async () => {
    await setSetting('outbound.payment_reminders', false);
    const customer = await h.seedCustomer();
    await billingContact(customer, 'Off Contact', 'off@switch.test');
    const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
    await h.actAs(finance);
    expect(await codeOf(send(invoice))).toBe('reminders_switched_off');
    expect(await rowsOf(invoice)).toHaveLength(0);
    expect(await mailsTo('off@switch.test')).toHaveLength(0);
  });

  it('an invoice on hold needs a reason', async () => {
    await setSetting('outbound.payment_reminders', true);
    const customer = await h.seedCustomer();
    await billingContact(customer, 'Hold Contact', 'hold@acme.test');
    const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
    await openHold(invoice);
    await h.actAs(finance);
    expect(await codeOf(send(invoice, {}))).toBe('invoice_on_hold');
    expect(await rowsOf(invoice)).toHaveLength(0);
    expect(await mailsTo('hold@acme.test')).toHaveLength(0);

    const dto = await send(invoice, { overrideReason: 'Customer asked for a copy' });
    expect(dto).toMatchObject({ state: 'sent', overrideReason: 'Customer asked for a copy' });
    expect(await mailsTo('hold@acme.test')).toHaveLength(1);
  });

  it('must not send after opt-out', async () => {
    await setSetting('outbound.payment_reminders', true);
    const customer = await h.seedCustomer();
    await billingContact(customer, 'Opted Contact', 'opted@acme.test');
    const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
    await optOut(customer);
    await h.actAs(finance);
    expect(await codeOf(send(invoice))).toBe('customer_opted_out');
    expect(await mailsTo('opted@acme.test')).toHaveLength(0);
    expect(await rowsOf(invoice)).toHaveLength(0);
  });

  it('must not send without a recipient', async () => {
    await setSetting('outbound.payment_reminders', true);
    const customer = await h.seedCustomer();
    // Neither counts: a contact that does not receive billing, and a billing contact that was removed (C31).
    await billingContact(customer, 'Not Billing', 'notbilling@acme.test', {
      receivesBilling: false,
    });
    await billingContact(customer, 'Removed Billing', 'removed@acme.test', {
      removedAt: new Date('2026-12-01T00:00:00Z'),
      removedBy: finance,
    });
    const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
    await h.actAs(finance);
    expect(await codeOf(send(invoice))).toBe('no_reminder_recipient');
    expect(await rowsOf(invoice)).toHaveLength(0);
    expect(await mailsTo('removed@acme.test')).toHaveLength(0);
  });

  it('a closed invoice takes no reminder', async () => {
    await setSetting('outbound.payment_reminders', true);
    const customer = await h.seedCustomer();
    await billingContact(customer, 'Draft Contact', 'draft@acme.test');
    const invoice = await draftInvoice(h.scopeA, customer, '1000.00');
    await h.actAs(finance);
    expect(await codeOf(send(invoice))).toBe('invoice_not_open');
    expect(await rowsOf(invoice)).toHaveLength(0);
  });

  it('the sales role may not send', async () => {
    await setSetting('outbound.payment_reminders', true);
    const customer = await h.seedCustomer(sales);
    await billingContact(customer, 'Sales Contact', 'sales@acme.test');
    const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
    await h.actAs(sales);
    await expect(send(invoice)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      reminders.send(h.scopeA, systemActor('reminders-test'), invoice, {}, randomUUID()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rowsOf(invoice)).toHaveLength(0);
  });

  it('the preview shows the sample email and the switch', async () => {
    await setSetting('outbound.payment_reminders', false);
    await h.actAs(finance);
    const { scope, actor } = h.caller.current();
    const off = await reminders.preview(scope, actor);
    expect(off.subject).toBe('Payment reminder for Sample Customer');
    expect(off.text).toContain('INV-2082/83-00011');
    expect(off.switchOn).toBe(false);
    await setSetting('outbound.payment_reminders', true);
    expect((await reminders.preview(scope, actor)).switchOn).toBe(true);
  });
});

it('keeps an unnamed portal recipient masked in the log and audit', async () => {
  await setSetting('outbound.payment_reminders', true);
  const customer = await h.seedCustomer();
  await portalUser(customer, 'unnamed@portal.test', null);
  const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
  await openHold(invoice);
  await h.actAs(finance);
  const result = await send(invoice, { overrideReason: 'Customer asked after delivery' });
  expect(result.recipients).toEqual([{ name: 'Portal user', emailMasked: 'u***@portal.test' }]);
  expect((await list(invoice))[0]?.recipients).toEqual(result.recipients);
  expect(await rowsOf(invoice)).toMatchObject([{ recipients: result.recipients }]);
  const audit = await h.ownerPool.query(
    'SELECT "after" FROM audit.audit_events WHERE tenant_id=$1 AND entity_id=$2',
    [h.tenantId, result.id],
  );
  const auditText = JSON.stringify(audit.rows);
  expect(auditText).not.toContain('unnamed@portal.test');
  expect(auditText).not.toContain('Customer asked after delivery');
});

it('does not send a second-entity invoice to a portal-only recipient', async () => {
  const customer = await h.seedCustomer();
  await portalUser(customer, 'second-entity@portal.test', 'Portal user');
  await withTx(h.db, h.scopeB, system, async (tx) => {
    await tx.insert(userEntities).values({ ...h.scopeB, userId: finance });
    await tx.execute(
      sql`INSERT INTO app.settings(tenant_id,organization_id,key,version,value) VALUES(${h.tenantId},${h.scopeB.organizationId},'outbound.payment_reminders',1,'true'::jsonb)`,
    );
  });
  const invoice = await issuedInvoice(h.scopeB, customer, '1000.00');
  await h.actAs(finance, 'B');
  expect(await codeOf(send(invoice))).toBe('no_reminder_recipient');
  expect(await mailsTo('second-entity@portal.test')).toHaveLength(0);
});

it('keeps an old email-shaped contact name out of reminder history after the address changes', async () => {
  await setSetting('outbound.payment_reminders', true);
  const customer = await h.seedCustomer();
  await billingContact(customer, 'Former address: old@billing.test', 'old@billing.test');
  await withTx(h.db, h.scopeA, system, async (tx) => {
    await tx
      .update(customerContacts)
      .set({ emailNorm: 'new@billing.test' })
      .where(
        and(eq(customerContacts.tenantId, h.tenantId), eq(customerContacts.customerId, customer)),
      );
  });
  const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
  await h.actAs(finance);
  const result = await send(invoice);
  expect(result.recipients).toEqual([
    { name: 'Billing contact', emailMasked: 'n***@billing.test' },
  ]);
  expect(JSON.stringify(await rowsOf(invoice))).not.toContain('old@billing.test');
});
