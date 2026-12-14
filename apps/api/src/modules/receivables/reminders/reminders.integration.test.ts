import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { DEFAULT_REMINDER_RULES } from '@bos/contracts';
import {
  activities,
  customerContacts,
  documents,
  documentVersions,
  idpOrgs,
  invoiceHolds,
  invoiceReminders,
  outbox,
  paymentPromises,
  userRoles,
  users,
} from '@bos/db';
import type { Queue } from 'bullmq';
import { and, asc, eq, inArray, like, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import type { UserDirectory } from '../../../platform/authz/user-directory';
import type { CoreConfig } from '../../../platform/config/config';
import { systemActor, withTx, type TxScope, type DbTransaction } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { startHarness, WORKSPACE_URL, type Harness } from '../../leads/test/harness';
import { LedgerService } from '../../ledger/ledger.service';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import type { SettingsService } from '../../../platform/settings/settings.service';
import { PAYMENT_INTAKE_OWNER_TYPE } from '../../payments/payment-owner.policy';
import { PaymentsService } from '../../payments/payments.service';
import { AllocationsService } from '../allocations.service';
import { RemindersSweeper, type ReminderCalendar } from './reminders.sweeper';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

/** 11:45 in Kathmandu on 2026-12-08. */
const NOW = '2026-12-08T06:00:00Z';

let h: Harness;
let notify: NotifyService;
let payments: PaymentsService;
let allocations: AllocationsService;
let finance: string;
let verifier: string;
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

const remindersOf = (invoiceId: string) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx
      .select()
      .from(invoiceReminders)
      .where(
        and(eq(invoiceReminders.tenantId, h.tenantId), eq(invoiceReminders.invoiceId, invoiceId)),
      )
      .orderBy(asc(invoiceReminders.dueOn), asc(invoiceReminders.stepKey)),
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

const calendar: ReminderCalendar = {
  daysBetween: vi.fn((_tx: DbTransaction, _scope: TxScope, from: string) =>
    Promise.resolve([{ date: from, kind: 'workday' as const, holidayName: null, published: true }]),
  ),
};
const sweeperAt = (iso: string, cal = calendar) =>
  new RemindersSweeper(
    new TenantRunner(h.db),
    new AuditService(h.db),
    notify,
    h.roleCache,
    cal,
    () => new Date(iso),
  );

const callsOf = (customer: string) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx
      .select()
      .from(activities)
      .where(and(eq(activities.customerId, customer), eq(activities.kind, 'collection_call'))),
  );

const openPromise = (invoiceId: string) =>
  withTx(h.db, h.scopeA, system, (tx) =>
    tx.insert(paymentPromises).values({
      ...h.scopeA,
      invoiceId,
      promisedDate: '2026-12-20',
      status: 'open',
      recordedByUserId: finance,
    }),
  );

async function submittedPayment(customerId: string, amount = '1000.00') {
  const documentId = randomUUID();
  const versionId = randomUUID();
  const actor = { kind: 'user' as const, id: finance, correlationId: randomUUID() };
  await withTx(h.db, h.scopeA, actor, async (tx) => {
    await tx.insert(documents).values({
      id: documentId,
      ...h.scopeA,
      ownerType: PAYMENT_INTAKE_OWNER_TYPE,
      ownerId: customerId,
      createdBy: finance,
    });
    await tx.insert(documentVersions).values({
      id: versionId,
      ...h.scopeA,
      documentId,
      version: 1,
      filename: 'slip.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1000,
      storageKey: `${h.tenantId}/${versionId}`,
      status: 'clean',
      uploadedBy: finance,
    });
  });
  return (
    await payments.submit(
      h.scopeA,
      actor,
      {
        customerId,
        currency: 'NPR',
        amount,
        tdsWithheld: '0.00',
        method: 'bank_transfer',
        receivedOn: '2026-11-08',
        proofDocumentIds: [documentId],
        intendedInvoiceIds: [],
      },
      'staff',
      randomUUID(),
    )
  ).id;
}

async function payInFull(invoiceId: string, customerId: string, amount: string) {
  const payment = await submittedPayment(customerId, amount);
  const actor = { kind: 'user' as const, id: verifier, correlationId: randomUUID() };
  await payments.verify(h.scopeA, actor, payment, { expectedVersion: 1 }, randomUUID());
  await allocations.allocate(
    h.scopeA,
    actor,
    payment,
    { lines: [{ invoiceId, amount }] },
    randomUUID(),
  );
}

async function fixture(email?: string, switchOn = true) {
  await setSetting('outbound.payment_reminders', switchOn);
  const customer = await h.seedCustomer();
  if (email !== undefined) await billingContact(customer, 'Billing', email);
  const invoice = await issuedInvoice(h.scopeA, customer, '1000.00');
  return { customer, invoice };
}

beforeAll(async () => {
  h = await startHarness({ Pool, drizzle });
  const config = {
    WORKSPACE_PUBLIC_URL: WORKSPACE_URL,
    PORTAL_PUBLIC_URL: 'https://portal.example.test',
  } as CoreConfig;
  notify = new NotifyService(
    h.db,
    config,
    {} as UserDirectory,
    { add: () => Promise.resolve(undefined) } as unknown as Queue,
  );
  finance = await h.member({ roles: ['finance'], displayName: 'Bina Finance' });
  verifier = await h.member({ roles: ['accountant'], displayName: 'Verifier' });
  const audit = new AuditService(h.db);
  const authz = { assert: () => undefined } as unknown as AuthzService;
  const settings = { get: () => Promise.resolve(7) } as unknown as SettingsService;
  payments = new PaymentsService(
    h.db,
    authz,
    new MoneyService(h.db, settings),
    new NumberingService(),
    audit,
    ledger,
    h.notify,
    () => new Date(NOW),
  );
  allocations = new AllocationsService(h.db, authz, audit, ledger);
});

afterAll(async () => {
  await h?.stop();
});

describe('payment reminders sweep (C25)', () => {
  it('with rules on, an overdue invoice gets one reminder: the latest step', async () => {
    const { customer, invoice } = await fixture('ana@one.test');
    const result = await sweeperAt(NOW).sweep();
    expect(result.failed).toBe(0);
    expect(result.tenants.failed).toEqual([]);
    const rows = await remindersOf(invoice);
    expect(rows).toMatchObject([
      { stepKey: 'before_3', state: 'skipped', skipReason: 'superseded' },
      { stepKey: 'after_1', state: 'skipped', skipReason: 'superseded' },
      { stepKey: 'after_7', state: 'sent', skipReason: null },
    ]);
    const mails = await mailsTo('ana@one.test');
    expect(mails).toHaveLength(1);
    expect(mails[0]?.dedupeKey).toBe(`invoice.reminder:${customer}:2026-12-08:ana@one.test`);
    const calls = await callsOf(customer);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.assigneeUserId).toBe(finance);
    expect(rows[2]?.outboxId).toBe(mails[0]?.id);
    expect(rows[2]?.collectionActivityId).toBe(calls[0]?.id);
  });
  it('a second run decides nothing again', async () => {
    const { customer, invoice } = await fixture('again@one.test');
    await sweeperAt(NOW).sweep();
    await sweeperAt(NOW).sweep();
    await sweeperAt('2026-12-08T09:00:00Z').sweep();
    expect(await remindersOf(invoice)).toHaveLength(3);
    expect(await mailsTo('again@one.test')).toHaveLength(1);
    expect(await callsOf(customer)).toHaveLength(1);
  });
  it('must not send for an invoice paid at send time', async () => {
    const { customer, invoice } = await fixture('paid@one.test');
    await payInFull(invoice, customer, '1000.00');
    await sweeperAt(NOW).remindCustomer(
      h.scopeA,
      systemActor('receivables-reminders'),
      { today: '2026-12-08', now: new Date(NOW), rules: DEFAULT_REMINDER_RULES, switchOn: true },
      customer,
      [{ invoiceId: invoice, customerPartyId: customer, dueDate: '2026-12-01' }],
    );
    expect(await remindersOf(invoice)).toMatchObject([
      { stepKey: 'after_7', state: 'skipped', skipReason: 'settled' },
    ]);
    expect(await mailsTo('paid@one.test')).toHaveLength(0);
    expect(await callsOf(customer)).toHaveLength(0);
  });
  it('with rules on, a disputed invoice gets no reminder', async () => {
    const { customer, invoice } = await fixture('hold@one.test', true);
    await openHold(invoice);
    await sweeperAt(NOW).sweep();
    expect(await remindersOf(invoice)).toMatchObject([
      { stepKey: 'before_3', skipReason: 'superseded' },
      { stepKey: 'after_1', skipReason: 'superseded' },
      { stepKey: 'after_7', state: 'skipped', skipReason: 'on_hold' },
    ]);
    expect(await mailsTo('hold@one.test')).toHaveLength(0);
    expect(await callsOf(customer)).toHaveLength(0);
  });
  it('must not send with an open promise', async () => {
    const { customer, invoice } = await fixture('promise@one.test', true);
    await openPromise(invoice);
    await sweeperAt(NOW).sweep();
    expect(await remindersOf(invoice)).toMatchObject([
      { stepKey: 'before_3', skipReason: 'superseded' },
      { stepKey: 'after_1', skipReason: 'superseded' },
      { stepKey: 'after_7', state: 'skipped', skipReason: 'promise_open' },
    ]);
    expect(await mailsTo('promise@one.test')).toHaveLength(0);
    expect(await callsOf(customer)).toHaveLength(0);
  });
  it('must not send while a payment proof waits', async () => {
    const { customer, invoice } = await fixture('proof@one.test', true);
    await submittedPayment(customer);
    await sweeperAt(NOW).sweep();
    expect(await remindersOf(invoice)).toMatchObject([
      { stepKey: 'before_3', skipReason: 'superseded' },
      { stepKey: 'after_1', skipReason: 'superseded' },
      { stepKey: 'after_7', state: 'skipped', skipReason: 'proof_pending' },
    ]);
    expect(await mailsTo('proof@one.test')).toHaveLength(0);
    expect(await callsOf(customer)).toHaveLength(0);
  });
  it('must not send after opt-out, but makes the task', async () => {
    const { customer, invoice } = await fixture('opt@one.test', true);
    await optOut(customer);
    await sweeperAt(NOW).sweep();
    expect(await remindersOf(invoice)).toMatchObject([
      { stepKey: 'before_3', skipReason: 'superseded' },
      { stepKey: 'after_1', skipReason: 'superseded' },
      { stepKey: 'after_7', state: 'skipped', skipReason: 'opted_out' },
    ]);
    expect(await mailsTo('opt@one.test')).toHaveLength(0);
    expect(await callsOf(customer)).toHaveLength(1);
  });
  it('must not send without a recipient, but makes the task', async () => {
    const { customer, invoice } = await fixture(undefined, true);

    await sweeperAt(NOW).sweep();
    expect(await remindersOf(invoice)).toMatchObject([
      { stepKey: 'before_3', skipReason: 'superseded' },
      { stepKey: 'after_1', skipReason: 'superseded' },
      { stepKey: 'after_7', state: 'skipped', skipReason: 'no_recipient' },
    ]);
    expect(
      await withTx(h.db, h.scopeA, system, (tx) =>
        tx
          .select()
          .from(outbox)
          .where(like(outbox.dedupeKey, `invoice.reminder:${customer}:2026-12-08:%`)),
      ),
    ).toHaveLength(0);
    expect(await callsOf(customer)).toHaveLength(1);
  });
  it('switched off: no email, rows skipped, task still made', async () => {
    const { customer, invoice } = await fixture('sw@off.test', false);

    await sweeperAt(NOW).sweep();
    expect(await remindersOf(invoice)).toMatchObject([
      { stepKey: 'before_3', skipReason: 'superseded' },
      { stepKey: 'after_1', skipReason: 'superseded' },
      { stepKey: 'after_7', state: 'skipped', skipReason: 'switched_off' },
    ]);
    expect(await mailsTo('sw@off.test')).toHaveLength(0);
    expect(await callsOf(customer)).toHaveLength(1);
  });
  it('two workers decide a step once', async () => {
    const { customer, invoice } = await fixture('race@one.test');
    const results = await Promise.all([sweeperAt(NOW).sweep(), sweeperAt(NOW).sweep()]);
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(await remindersOf(invoice)).toHaveLength(3);
    expect(await mailsTo('race@one.test')).toHaveLength(1);
    expect(await callsOf(customer)).toHaveLength(1);
  });
  it('turned on late, only the latest due step sends', async () => {
    const { invoice } = await fixture('late@one.test');
    await sweeperAt('2026-12-31T06:00:00Z').sweep();
    expect(await remindersOf(invoice)).toMatchObject(
      ['before_3', 'after_1', 'after_7', 'after_15', 'after_30'].map((stepKey, i) => ({
        stepKey,
        state: i === 4 ? 'sent' : 'skipped',
        skipReason: i === 4 ? null : 'superseded',
      })),
    );
    expect(await mailsTo('late@one.test')).toHaveLength(1);
  });
  it('waits for the send hour, skips Saturday and holidays', async () => {
    const { invoice } = await fixture('hour@one.test');
    await sweeperAt('2026-12-08T03:00:00Z').sweep();
    expect(await remindersOf(invoice)).toHaveLength(0);
    await sweeperAt('2026-12-12T06:00:00Z').sweep();
    expect(await remindersOf(invoice)).toHaveLength(0);
    await sweeperAt(NOW, {
      daysBetween: (_tx, _scope, from) =>
        Promise.resolve([
          { date: from, kind: 'holiday' as const, holidayName: 'Holiday', published: true },
        ]),
    }).sweep();
    expect(await remindersOf(invoice)).toHaveLength(0);
    await sweeperAt(NOW).sweep();
    expect(await remindersOf(invoice)).toHaveLength(3);
  });
  it('emails active portal users who may read invoices', async () => {
    const { customer, invoice } = await fixture();
    const other = await h.seedCustomer();
    for (const [partyId, email] of [
      [customer, 'Paul@Acme.test'],
      [other, 'other@Acme.test'],
    ] as const) {
      await withTx(h.db, h.scopeA, system, async (tx) => {
        const user = randomUUID();
        // createParty already creates the customer IdP organization.
        const [org] = await tx
          .select({ id: idpOrgs.id })
          .from(idpOrgs)
          .where(and(eq(idpOrgs.tenantId, h.tenantId), eq(idpOrgs.partyId, partyId)));
        if (!org) throw new Error('Missing customer IdP organization');
        await tx.insert(users).values({
          id: user,
          tenantId: h.tenantId,
          idpOrgId: org.id,
          zitadelUserId: randomUUID(),
          email,
          displayName: 'Paul Portal',
          status: 'active',
        });
        await tx
          .insert(userRoles)
          .values({ tenantId: h.tenantId, userId: user, roleKey: 'customer_user' });
      });
    }
    await sweeperAt(NOW).sweep();
    expect(await mailsTo('Paul@Acme.test')).toHaveLength(1);
    expect(await mailsTo('other@Acme.test')).toHaveLength(0);
    expect((await remindersOf(invoice))[2]?.recipients).toEqual([
      { name: 'Paul Portal', emailMasked: 'P***@Acme.test' },
    ]);
  });
});

it('rechecks the switch when a customer is processed after the administrator has disabled reminders', async () => {
  const { customer, invoice } = await fixture('stale-switch@one.test');
  await setSetting('outbound.payment_reminders', false);
  await sweeperAt(NOW).remindCustomer(
    h.scopeA,
    systemActor('receivables-reminders'),
    { today: '2026-12-08', now: new Date(NOW), rules: DEFAULT_REMINDER_RULES, switchOn: true },
    customer,
    [{ invoiceId: invoice, customerPartyId: customer, dueDate: '2026-12-01' }],
  );
  expect((await remindersOf(invoice))[2]).toMatchObject({
    state: 'skipped',
    skipReason: 'switched_off',
  });
  expect(await mailsTo('stale-switch@one.test')).toHaveLength(0);
  expect(await callsOf(customer)).toHaveLength(1);
});

it('leaves a newly due invoice undecided after the customer was already emailed today', async () => {
  const email = 'late-same-day@one.test';
  const { customer, invoice } = await fixture(email);
  await sweeperAt(NOW).sweep();
  expect((await remindersOf(invoice))[2]?.state).toBe('sent');
  const later = await issuedInvoice(h.scopeA, customer, '2000.00');
  await sweeperAt('2026-12-08T09:00:00Z').sweep();
  expect(await remindersOf(later)).toHaveLength(0);
  expect(await mailsTo(email)).toHaveLength(1);
  expect(await callsOf(customer)).toHaveLength(1);

  await sweeperAt('2026-12-09T06:00:00Z').sweep();
  expect((await remindersOf(later))[2]?.state).toBe('sent');
  const mails = await mailsTo(email);
  expect(mails).toHaveLength(2);
  const next = mails.find(
    (m) => m.dedupeKey === `invoice.reminder:${customer}:2026-12-09:${email}`,
  );
  expect(next?.bodyText).toContain('Amount due: NPR 2,000.00');
  expect(await callsOf(customer)).toHaveLength(2);
});

it('writes a complete oversized decision set above PostgreSQL parameter limit atomically', async () => {
  const email = 'oversized-decisions@one.test';
  const { customer, invoice } = await fixture(email);
  await setSetting('receivables.reminders', {
    steps: [-3, 0, 1, 2, 3, 4, 5, 7].map((offsetDays) => ({ offsetDays, createTask: false })),
    sendHour: 10,
    skipSaturday: true,
  });
  const ids = [invoice];
  try {
    for (let i = 0; i < 699; i++) ids.push(await issuedInvoice(h.scopeA, customer, '1000.00'));
    await sweeperAt('2026-12-10T06:00:00Z').sweep();
    const mail = await mailsTo(email);
    expect(mail).toHaveLength(1);
    expect(mail[0]?.bodyText).toContain('Number of invoices: 700.');
    expect(mail[0]?.bodyText).toContain('Amount due: NPR 7,00,000.00');
    const rows = await withTx(h.db, h.scopeA, system, (tx) =>
      tx.select().from(invoiceReminders).where(inArray(invoiceReminders.invoiceId, ids)),
    );
    expect(rows).toHaveLength(5600);
    const sent = rows.filter((r) => r.state === 'sent');
    expect(sent).toHaveLength(700);
    expect(sent.every((r) => r.outboxId === mail[0]?.id)).toBe(true);
  } finally {
    await setSetting('receivables.reminders', DEFAULT_REMINDER_RULES);
  }
}, 120_000);

it('includes the full balance of an oversized customer in one daily email', async () => {
  const email = 'large-customer@one.test';
  const { customer, invoice } = await fixture(email);
  await setSetting('receivables.reminders', {
    steps: [{ offsetDays: 1, createTask: false }],
    sendHour: 10,
    skipSaturday: true,
  });
  const ids = [invoice];
  try {
    for (let i = 0; i < 500; i++) ids.push(await issuedInvoice(h.scopeA, customer, '1000.00'));
    await sweeperAt(NOW).sweep();
    const first = await mailsTo(email);
    expect(first).toHaveLength(1);
    expect(first[0]?.bodyText).toContain('Number of invoices: 501.');
    expect(first[0]?.bodyText).toContain('Amount due: NPR 5,01,000.00');
    await sweeperAt(NOW).sweep();
    expect(await mailsTo(email)).toHaveLength(1);
    const rows = await withTx(h.db, h.scopeA, system, (tx) =>
      tx.select().from(invoiceReminders).where(inArray(invoiceReminders.invoiceId, ids)),
    );
    expect(rows).toHaveLength(501);
    expect(rows.every((r) => r.state === 'sent' && r.outboxId === first[0]?.id)).toBe(true);
  } finally {
    await setSetting('receivables.reminders', DEFAULT_REMINDER_RULES);
  }
}, 120_000);

it('does not let a fully deferred customer hold up a later customer', async () => {
  await setSetting('outbound.payment_reminders', true);
  await setSetting('receivables.reminders', {
    steps: [{ offsetDays: 1, createTask: false }],
    sendHour: 10,
    skipSaturday: true,
  });
  const customers = [await h.seedCustomer(), await h.seedCustomer()].sort();
  const firstCustomer = customers[0]!,
    laterCustomer = customers[1]!;
  await billingContact(firstCustomer, 'First', 'first-deferred@one.test');
  await billingContact(laterCustomer, 'Second', 'second-due@one.test');
  const initial = await issuedInvoice(h.scopeA, firstCustomer, '1000.00');
  try {
    await sweeperAt(NOW).sweep();
    expect((await remindersOf(initial))[0]?.state).toBe('sent');
    const ids: string[] = [];
    for (let i = 0; i < 501; i++) ids.push(await issuedInvoice(h.scopeA, firstCustomer, '1000.00'));
    const later = await issuedInvoice(h.scopeA, laterCustomer, '2000.00');
    await sweeperAt(NOW).sweep();
    expect(await mailsTo('first-deferred@one.test')).toHaveLength(1);
    expect(
      await withTx(h.db, h.scopeA, system, (tx) =>
        tx.select().from(invoiceReminders).where(inArray(invoiceReminders.invoiceId, ids)),
      ),
    ).toHaveLength(0);
    expect(await mailsTo('second-due@one.test')).toHaveLength(1);
    expect((await remindersOf(later))[0]?.state).toBe('sent');
  } finally {
    await setSetting('receivables.reminders', DEFAULT_REMINDER_RULES);
  }
}, 120_000);
