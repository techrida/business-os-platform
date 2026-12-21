import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { GL_ACCOUNT_ROLES, type PostingEventV2 } from '@bos/contracts';
import {
  createCompanyBankAccount,
  createDb,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
  glAccountLinks,
  glAccountRoles,
  glAccounts,
  glBooks,
  invoiceLines,
  invoices,
  openItemAllocations,
  openItems,
  payments,
  postingEvents,
  postingRuleSets,
  postingRules,
  scoped,
  vendorBillLines,
  vendorBills,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Dec, roundMoney, toNpr } from '@bos/money-rules';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { and, asc, desc, eq, isNull, notExists, sql } from 'drizzle-orm';

import { UserDirectory } from '../../../../platform/authz/user-directory';
import { CoreConfig } from '../../../../platform/config/config';
import { DB, PG_POOL, TenantRunner, type Db } from '../../../../platform/db/db.module';
import {
  type Actor,
  READ_ONLY,
  systemActor,
  type TxScope,
  withTx,
} from '../../../../platform/db/tx';
import { OUTBOX_QUEUE } from '../../../../platform/notify/notify.constants';
import { kathmanduDay } from '../../../invoices/invoice-support';
import { creditNoteNpr } from '../../../invoices/notes/credit-note-npr';
import { LedgerService } from '../../../ledger/ledger.service';
import { reversalSourceId } from '../../../payments/payments.service';
import { GlEngineModule } from '../../engine/gl-engine.module';
import { GL_POST_QUEUE } from '../../engine/gl-post.constants';
import { GlPosterService } from '../../engine/gl-poster.service';
import { PostingLoaderRegistry } from '../../engine/posting-loader.registry';
import { PostingPreviewService } from '../../engine/posting-preview.service';
import { TieOutRegistry } from '../../engine/tie-out.registry';
import { postingRuleTemplate } from '../../templates/default-rules';
import { GlLoadersModule } from '../gl-loaders.module';
import { money2 } from '../loader-support';

class RoleDirectory extends UserDirectory {
  resolve(): never {
    throw new Error('not used');
  }
  emailOf(): Promise<string | null> {
    return Promise.resolve(null);
  }
  async userIdsWithRole(
    scope: TxScope,
    role: string,
    q?: Parameters<UserDirectory['userIdsWithRole']>[2],
  ): Promise<string[]> {
    const runner = q;
    if (!runner) return [];
    const { rows } = await runner.execute<{ user_id: string }>(sql`
      SELECT ur.user_id FROM app.user_roles ur
      JOIN app.user_entities ue ON ue.tenant_id = ur.tenant_id AND ue.user_id = ur.user_id
      WHERE ur.tenant_id = ${scope.tenantId} AND ue.organization_id = ${scope.organizationId} AND ur.role_key = ${role}
      ORDER BY ur.user_id`);
    return rows.map((row) => row.user_id);
  }
}

export interface World {
  scope: TxScope;
  idpOrgId: string;
  user: Actor;
  verifierUserId: string;
  customerId: string;
  vendorId: string;
  taxCodeCreditable: string;
  taxCodeNonCreditable: string;
  taxCodeExempt: string;
  withholdingCodeId: string;
  expenseAccountId: string;
  bankAccountId: string;
}

export interface LoaderHarness {
  testDb: TestDatabase;
  appPool: DbHandle['pool'];
  ownerPool: DbHandle['pool'];
  db: Db;
  moduleRef: TestingModule;
  ledger: LedgerService;
  poster: GlPosterService;
  preview: PostingPreviewService;
  loaders: PostingLoaderRegistry;
  tieOutRegistry: TieOutRegistry;
  newWorld: () => Promise<World>;
  seedBooks: (
    w: World,
    options?: { state?: 'trial' | 'live'; generation?: number; booksStartDate?: string | null },
  ) => Promise<void>;
  issueInvoice: (
    w: World,
    d: {
      kind?: 'tax_invoice' | 'debit_note';
      currency?: 'NPR' | 'INR' | 'USD';
      rate?: string;
      issueDate: string;
      originalInvoiceId?: string;
      lines: readonly { supplyKind: 'goods' | 'service' | null; taxable: string; vat: string }[];
    },
  ) => Promise<{
    invoiceId: string;
    openItemId: string;
    eventId: string;
    total: string;
    amountNpr: string;
  }>;
  verifyPayment: (
    w: World,
    d: {
      currency?: 'NPR' | 'INR' | 'USD';
      rate?: string;
      receivedOn: string;
      amount: string;
      tdsWithheld?: string;
      withholdingCodeId?: string | null;
    },
  ) => Promise<{
    paymentId: string;
    openItemId: string;
    eventId: string;
    settles: string;
    settlesNpr: string;
  }>;
  allocate: (
    w: World,
    debitItemId: string,
    creditItemId: string,
    amount: string,
  ) => Promise<{ allocationId: string; eventId: string }>;
  reversePayment: (
    w: World,
    paymentId: string,
    reason: string,
    reversedDate?: string,
  ) => Promise<{
    reversalItemId: string;
    offsetAllocationId: string;
    reversalAllocationIds: string[];
    eventId: string;
  }>;
  issueCreditNote: (
    w: World,
    originalId: string,
    d: {
      issueDate: string;
      lines: readonly { supplyKind: 'goods' | 'service' | null; taxable: string; vat: string }[];
      amountNpr?: string;
    },
  ) => Promise<{ creditNoteId: string; openItemId: string; eventId: string; amountNpr: string }>;
  approveBill: (
    w: World,
    d: {
      currency?: 'NPR' | 'INR' | 'USD';
      rate?: string;
      invoiceDate: string;
      lines: readonly {
        accountId?: string | null;
        net: string;
        vat: string;
        creditable?: boolean;
        tds?: string;
        projectId?: string | null;
        costCenterId?: string | null;
      }[];
    },
  ) => Promise<{ billId: string; openItemId: string; eventId: string; payableTotal: string }>;
  voidBill: (
    w: World,
    billId: string,
    voidDate?: string,
  ) => Promise<{ debitItemId: string; allocationId: string; eventId: string }>;
  postAll: (w: World) => Promise<Record<string, 'posted' | 'exception' | 'skipped'>>;
  tieOuts: (
    w: World,
    asOf: string,
  ) => Promise<{ key: string; label: string; left: string; right: string; difference: string }[]>;
  loadEvent: (scope: TxScope, eventId: string) => Promise<PostingEventV2 | null>;
  stop: () => Promise<void>;
}

export type Drizzle = (options: { client: never }) => Db;

export async function seedAccountRoles(
  tx: Parameters<Parameters<typeof withTx>[3]>[0],
  scope: TxScope,
  options: { codePrefix?: string; createdBy?: string } = {},
): Promise<void> {
  const prefix = options.codePrefix ?? 'R-';
  for (const role of GL_ACCOUNT_ROLES) {
    const normalSide =
      role.accountType === 'asset' || role.accountType === 'expense' ? 'debit' : 'credit';
    const isControl =
      role.key === 'ar_control' ||
      role.key === 'customer_advances' ||
      role.key === 'ap_control' ||
      role.key === 'vendor_advances';
    const [account] = await tx
      .insert(glAccounts)
      .values({
        ...scope,
        code: `${prefix}${role.key}`,
        name: role.label,
        type: role.accountType,
        normalSide,
        isControl,
        effectiveFrom: '2000-01-01',
      })
      .returning({ id: glAccounts.id });
    await tx.insert(glAccountRoles).values({
      ...scope,
      roleKey: role.key,
      glAccountId: account!.id,
      effectiveFrom: '2000-01-01',
      ...(options.createdBy === undefined ? {} : { createdBy: options.createdBy }),
    });
  }
}

export async function createLoaderHarness(drizzle: Drizzle): Promise<LoaderHarness> {
  const testDb = await createTestDatabase();
  const { pool: ownerPool } = createDb(testDb.ownerUrl, { max: 4 });
  const { pool: appPool } = createDb(testDb.appNoRlsUrl, { max: 10 });
  const db = drizzle({ client: appPool as never });
  const ledger = new LedgerService();
  const noopQueue = { add: () => Promise.resolve(), close: () => Promise.resolve() };

  @Global()
  @Module({
    imports: [
      BullModule.forRoot({
        connection: { host: '127.0.0.1', port: 1, lazyConnect: true, enableOfflineQueue: false },
      }),
    ],
    providers: [
      { provide: DB, useValue: db },
      { provide: PG_POOL, useValue: appPool },
      { provide: CoreConfig, useValue: {} },
      { provide: UserDirectory, useClass: RoleDirectory },
      TenantRunner,
    ],
    exports: [DB, PG_POOL, CoreConfig, UserDirectory, TenantRunner, BullModule],
  })
  class TestPlatformModule {}

  const moduleRef = await Test.createTestingModule({
    imports: [TestPlatformModule, GlEngineModule, GlLoadersModule],
  })
    .overrideProvider(getQueueToken(GL_POST_QUEUE))
    .useValue(noopQueue)
    .overrideProvider(getQueueToken(OUTBOX_QUEUE))
    .useValue(noopQueue)
    .compile();
  await moduleRef.init();

  const poster = moduleRef.get(GlPosterService);
  const preview = moduleRef.get(PostingPreviewService);
  const loaders = moduleRef.get(PostingLoaderRegistry);
  const tieOutRegistry = moduleRef.get(TieOutRegistry);

  let docSeq = 0;

  const newWorld = async (): Promise<World> => {
    const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
    const scope = { tenantId, organizationId };
    const { userId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId,
      roleKeys: ['finance'],
    });
    const { userId: verifierUserId } = await createStaffUser(appPool, {
      ...scope,
      idpOrgId,
      roleKeys: ['finance'],
    });
    const user: Actor = {
      kind: 'user',
      id: userId,
      correlationId: `gl-loaders-test:${randomUUID()}`,
    };
    const customer = await createParty(appPool, { tenantId, organizationId, kind: 'customer' });
    const vendor = await createParty(appPool, { tenantId, organizationId, kind: 'vendor' });
    const expenseAccount = await createExpenseAccount(appPool, scope);
    const bankAccount = await createCompanyBankAccount(appPool, scope);

    const ids = await withTx(db, scope, systemActor('harness'), async (tx) => {
      await tx.execute(sql`
        UPDATE app.parties
           SET legal_name = 'Himal Traders Pvt. Ltd.',
               address_line = 'Thamel 4', address_city = 'Kathmandu'
         WHERE id = ${customer.partyId}::uuid AND tenant_id = ${tenantId}::uuid`);
      await tx.execute(sql`
        INSERT INTO app.customers (id, tenant_id)
        VALUES (${customer.partyId}::uuid, ${tenantId}::uuid)`);
      await tx.execute(sql`
        UPDATE app.parties
           SET legal_name = 'Everest Suppliers',
               pan_vat_no = ${String(400_000_000 + (docSeq += 1))}
         WHERE id = ${vendor.partyId}::uuid AND tenant_id = ${tenantId}::uuid`);
      await tx.execute(sql`
        INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
        VALUES (${vendor.partyId}::uuid, ${tenantId}::uuid, 'approved',
                ${userId}::uuid, ${verifierUserId}::uuid)`);
      await tx.execute(sql`
        INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
        VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${vendor.partyId}::uuid, true)`);
      const vatCred = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${tenantId}::uuid, 'VAT13', 'VAT 13% Creditable', 'vat', 1300, true, '2000-01-01')
        RETURNING id`);
      const vatNonCred = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${tenantId}::uuid, 'VAT13NC', 'VAT 13% Non-Creditable', 'vat', 1300, false, '2000-01-01')
        RETURNING id`);
      const exempt = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
        VALUES (${tenantId}::uuid, 'EXEMPT', 'Exempt', 'exempt', 0, false, '2000-01-01')
        RETURNING id`);
      const wht = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.withholding_codes (tenant_id, code, name, applies_to, rate_bp, effective_from)
        VALUES (${tenantId}::uuid, 'TDS15', 'TDS 1.5%', 'both', 150, '2000-01-01')
        RETURNING id`);
      return {
        taxCodeCreditable: vatCred.rows[0]!.id,
        taxCodeNonCreditable: vatNonCred.rows[0]!.id,
        taxCodeExempt: exempt.rows[0]!.id,
        withholdingCodeId: wht.rows[0]!.id,
      };
    });

    return {
      scope,
      idpOrgId,
      user,
      verifierUserId,
      customerId: customer.partyId,
      vendorId: vendor.partyId,
      ...ids,
      expenseAccountId: expenseAccount.id,
      bankAccountId: bankAccount.id,
    };
  };

  const seedBooks: LoaderHarness['seedBooks'] = async (w, options = {}) => {
    const state = options.state ?? 'trial';
    const generation = options.generation ?? 1;
    const booksStartDate = options.booksStartDate ?? null;
    await withTx(db, w.scope, systemActor('harness'), async (tx) => {
      await tx.insert(glBooks).values({
        ...w.scope,
        state,
        currentGeneration: generation,
        booksStartDate,
        ...(state === 'live' ? { openedAt: new Date(), openedBy: w.user.id } : {}),
      });
      await seedAccountRoles(tx, w.scope);
      const [expenseGl] = await tx
        .insert(glAccounts)
        .values({
          ...w.scope,
          code: 'E-1',
          name: 'Operating Expense',
          type: 'expense',
          normalSide: 'debit',
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id });
      await tx.insert(glAccountLinks).values({
        ...w.scope,
        ownerType: 'expense_account',
        ownerId: w.expenseAccountId,
        purpose: 'expense',
        glAccountId: expenseGl!.id,
      });
      const [bankGl] = await tx
        .insert(glAccounts)
        .values({
          ...w.scope,
          code: 'B-1',
          name: 'Primary Bank',
          type: 'asset',
          normalSide: 'debit',
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id });
      await tx.insert(glAccountLinks).values({
        ...w.scope,
        ownerType: 'company_bank_account',
        ownerId: w.bankAccountId,
        purpose: 'bank',
        glAccountId: bankGl!.id,
      });
      const [ruleSet] = await tx
        .insert(postingRuleSets)
        .values({
          ...w.scope,
          version: 1,
          status: 'draft',
          isExample: true,
          createdBy: w.user.id,
        })
        .returning({ id: postingRuleSets.id });
      await tx.insert(postingRules).values(
        postingRuleTemplate().map((rule) => ({
          ...w.scope,
          ruleSetId: ruleSet!.id,
          eventType: rule.eventType,
          componentKey: rule.componentKey,
          lineNo: rule.lineNo,
          side: rule.side,
          accountSource: rule.accountSource,
          roleKey: rule.roleKey ?? null,
          linkPurpose: rule.linkPurpose ?? null,
          glAccountId: rule.glAccountId ?? null,
          condition: rule.condition ?? null,
          carryDimensions: [...rule.carryDimensions],
          memoTemplate: rule.memoTemplate ?? null,
        })),
      );
      await tx
        .update(postingRuleSets)
        .set({ status: 'active', effectiveFrom: '2000-01-01', activatedAt: new Date() })
        .where(eq(postingRuleSets.id, ruleSet!.id));
    });
  };

  const issueInvoice: LoaderHarness['issueInvoice'] = async (w, d) => {
    const kind = d.kind ?? 'tax_invoice';
    const currency = d.currency ?? 'NPR';
    const fxRate =
      currency === 'NPR'
        ? '1.000000'
        : (d.rate ?? (currency === 'INR' ? '1.600000' : '133.470000'));
    const seq = (docSeq += 1);
    const number = `${kind === 'debit_note' ? 'DN' : 'INV'}-H-${String(seq).padStart(5, '0')}`;
    let taxableVat = new Dec(0);
    let exempt = new Dec(0);
    let vat = new Dec(0);
    for (const line of d.lines) {
      const lineVat = new Dec(line.vat);
      const lineTaxable = new Dec(line.taxable);
      if (lineVat.gt(0)) taxableVat = taxableVat.plus(lineTaxable);
      else exempt = exempt.plus(lineTaxable);
      vat = vat.plus(lineVat);
    }
    const subtotal = taxableVat.plus(exempt);
    const total = subtotal.plus(vat);
    const amountNpr = currency === 'NPR' ? total : toNpr(total, currency, fxRate);

    return withTx(db, w.scope, w.user, async (tx) => {
      let originalInvoiceId = d.originalInvoiceId ?? null;
      if (kind === 'debit_note' && originalInvoiceId === null) {
        const [orig] = await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(
            scoped(w.scope).where(
              invoices,
              and(eq(invoices.kind, 'tax_invoice'), eq(invoices.status, 'issued')),
            ),
          )
          .orderBy(desc(invoices.createdAt))
          .limit(1);
        originalInvoiceId = orig?.id ?? null;
      }
      const [draft] = await tx
        .insert(invoices)
        .values({
          ...w.scope,
          kind,
          customerPartyId: w.customerId,
          manualReason: kind === 'tax_invoice' ? 'harness test' : null,
          originalInvoiceId,
          noteReason: kind === 'debit_note' ? 'debit note harness' : null,
          currency,
          subtotal: money2(subtotal),
          discountAmount: '0.00',
          taxableVatAmount: money2(taxableVat),
          exemptAmount: money2(exempt),
          zeroRatedAmount: '0.00',
          taxAmount: money2(vat),
          total: money2(total),
          dueDate: '2027-12-31',
          createdBy: w.user.id,
        })
        .returning({ id: invoices.id });
      const invoiceId = draft!.id;
      await tx.insert(invoiceLines).values(
        d.lines.map((line, i) => ({
          ...w.scope,
          invoiceId,
          lineNo: i + 1,
          description: `Line ${i + 1}`,
          supplyKind: line.supplyKind,
          uom: 'unit',
          quantity: '1.0000',
          unitPrice: money2(line.taxable),
          taxCodeId: new Dec(line.vat).gt(0) ? w.taxCodeCreditable : w.taxCodeExempt,
          gross: money2(line.taxable),
          discountAlloc: '0.00',
          taxable: money2(line.taxable),
        })),
      );
      await tx.execute(sql`
        UPDATE app.invoices
           SET status = 'issued',
               number = ${number},
               seq = ${seq},
               fiscal_year = '2083/84',
               issue_date = ${d.issueDate}::date,
               issue_date_bs = '2083-07-20',
               issued_at = now(),
               issued_by = ${w.user.id}::uuid,
               fx_rate = ${fxRate}::numeric,
               fx_source = ${currency === 'NPR' ? null : 'harness'},
               fx_date = ${currency === 'NPR' ? null : d.issueDate}::date,
               amount_npr = ${money2(amountNpr)}::numeric,
               seller_snapshot = '{"legalName":"Techrida"}'::jsonb,
               buyer_snapshot = '{"legalName":"Himal Traders"}'::jsonb,
               content_hash = decode(repeat('ab', 32), 'hex')
         WHERE id = ${invoiceId}::uuid`);
      const sourceType = kind === 'debit_note' ? 'debit_note' : 'tax_invoice';
      const { item } = await ledger.openItem(tx, w.scope, w.user, {
        side: 'receivable',
        direction: 'debit',
        partyId: w.customerId,
        sourceType,
        sourceId: invoiceId,
        currency,
        amount: money2(total),
        amountNpr: money2(amountNpr),
        fxRate,
        fxSource: currency === 'NPR' ? null : 'harness',
        fxDate: currency === 'NPR' ? null : d.issueDate,
        documentDate: d.issueDate,
        accountingDate: d.issueDate,
        dueDate: '2027-12-31',
      });
      const { event } = await ledger.recordEvent(tx, w.scope, w.user, {
        sourceType,
        sourceId: invoiceId,
        event: kind === 'debit_note' ? 'debit_note_issued' : 'invoice_issued',
        accountingDate: d.issueDate,
        payload: {
          openItemId: item.id,
          number,
          currency,
          total: money2(total),
          taxAmount: money2(vat),
          amountNpr: money2(amountNpr),
          fxRate,
          issueDate: d.issueDate,
          dueDate: '2027-12-31',
        },
      });
      return {
        invoiceId,
        openItemId: item.id,
        eventId: event.id,
        total: money2(total),
        amountNpr: money2(amountNpr),
      };
    });
  };

  const verifyPayment: LoaderHarness['verifyPayment'] = async (w, d) => {
    const currency = d.currency ?? 'NPR';
    const fxRate =
      currency === 'NPR'
        ? '1.000000'
        : (d.rate ?? (currency === 'INR' ? '1.600000' : '134.000000'));
    const seq = (docSeq += 1);
    const number = `RCPT-H-${String(seq).padStart(5, '0')}`;
    const amount = new Dec(d.amount);
    const tdsWithheld = new Dec(d.tdsWithheld ?? '0.00');
    const amountNpr = currency === 'NPR' ? amount : toNpr(amount, currency, fxRate);
    const tdsNpr = currency === 'NPR' ? tdsWithheld : roundMoney(tdsWithheld.times(fxRate));
    const settles = amount.plus(tdsWithheld);
    const settlesNpr = amountNpr.plus(tdsNpr);

    return withTx(db, w.scope, w.user, async (tx) => {
      const [row] = await tx
        .insert(payments)
        .values({
          ...w.scope,
          customerPartyId: w.customerId,
          status: 'submitted',
          method: 'bank_transfer',
          currency,
          amount: money2(amount),
          tdsWithheld: money2(tdsWithheld),
          withholdingCodeId:
            d.withholdingCodeId !== undefined
              ? d.withholdingCodeId
              : tdsWithheld.gt(0)
                ? w.withholdingCodeId
                : null,
          receivedOn: d.receivedOn,
          submittedBy: w.user.id,
          channel: 'staff',
        })
        .returning({ id: payments.id });
      const paymentId = row!.id;
      const { item } = await ledger.openItem(tx, w.scope, w.user, {
        side: 'receivable',
        direction: 'credit',
        partyId: w.customerId,
        sourceType: 'payment',
        sourceId: paymentId,
        currency,
        amount: money2(settles),
        amountNpr: money2(settlesNpr),
        fxRate,
        fxSource: currency === 'NPR' ? null : 'harness',
        fxDate: currency === 'NPR' ? null : d.receivedOn,
        documentDate: d.receivedOn,
        accountingDate: d.receivedOn,
      });
      const { event } = await ledger.recordEvent(tx, w.scope, w.user, {
        sourceType: 'payment',
        sourceId: paymentId,
        event: 'payment_verified',
        accountingDate: d.receivedOn,
        payload: {
          openItemId: item.id,
          currency,
          amount: money2(amount),
          tdsWithheld: money2(tdsWithheld),
          settles: money2(settles),
          settlesNpr: money2(settlesNpr),
          fxRate,
        },
      });
      await tx
        .update(payments)
        .set({
          status: 'verified',
          verifiedBy: w.verifierUserId,
          verifiedAt: new Date(),
          fxRate,
          fxSource: currency === 'NPR' ? null : 'harness',
          fxDate: currency === 'NPR' ? null : d.receivedOn,
          amountNpr: money2(amountNpr),
          tdsNpr: money2(tdsNpr),
          number,
          seq,
          fiscalYear: '2083/84',
        })
        .where(eq(payments.id, paymentId));
      return {
        paymentId,
        openItemId: item.id,
        eventId: event.id,
        settles: money2(settles),
        settlesNpr: money2(settlesNpr),
      };
    });
  };

  const allocate: LoaderHarness['allocate'] = async (w, debitItemId, creditItemId, amount) => {
    return withTx(db, w.scope, w.user, async (tx) => {
      const allocation = await ledger.allocate(tx, w.scope, w.user, {
        debitItemId,
        creditItemId,
        amount,
        accountingDate: (
          await tx
            .select({ documentDate: openItems.documentDate })
            .from(openItems)
            .where(scoped(w.scope).where(openItems, eq(openItems.id, debitItemId)))
        )[0]!.documentDate,
      });
      const [event] = await tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          scoped(w.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, allocation.id),
              eq(postingEvents.event, 'allocation'),
            ),
          ),
        );
      return { allocationId: allocation.id, eventId: event!.id };
    });
  };

  const reversePayment: LoaderHarness['reversePayment'] = async (
    w,
    paymentId,
    reason,
    reversedDate,
  ) => {
    return withTx(db, w.scope, w.user, async (tx) => {
      const [payment] = await tx
        .select()
        .from(payments)
        .where(scoped(w.scope).where(payments, eq(payments.id, paymentId)));
      if (!payment) throw new Error(`payment ${paymentId} not found`);
      const [credit] = await tx
        .select()
        .from(openItems)
        .where(
          scoped(w.scope).where(
            openItems,
            and(eq(openItems.sourceType, 'payment'), eq(openItems.sourceId, paymentId)),
          ),
        );
      if (!credit) throw new Error(`payment ${paymentId} open item not found`);
      const forward = await tx
        .select()
        .from(openItemAllocations)
        .where(
          scoped(w.scope).where(
            openItemAllocations,
            and(
              eq(openItemAllocations.creditItemId, credit.id),
              isNull(openItemAllocations.reversesAllocationId),
            ),
          ),
        )
        .orderBy(asc(openItemAllocations.id));
      const reversed = await tx
        .select({ id: openItemAllocations.reversesAllocationId })
        .from(openItemAllocations)
        .where(
          scoped(w.scope).where(
            openItemAllocations,
            eq(openItemAllocations.creditItemId, credit.id),
          ),
        );
      const alreadyReversed = new Set(reversed.map((r) => r.id).filter((id) => id !== null));
      const live = forward.filter((a) => !alreadyReversed.has(a.id));
      const reversalAllocationIds: string[] = [];
      for (const alloc of live) {
        const { allocation } = await ledger.reverseAllocation(tx, w.scope, w.user, {
          allocationId: alloc.id,
          reason,
          accountingDate: payment.receivedOn,
        });
        reversalAllocationIds.push(allocation.id);
      }
      const docDate = reversedDate ?? kathmanduDay(new Date());
      const { item: debit } = await ledger.openItem(tx, w.scope, w.user, {
        side: 'receivable',
        direction: 'debit',
        partyId: w.customerId,
        sourceType: 'payment',
        sourceId: reversalSourceId(payment.id),
        currency: credit.currency,
        amount: money2(credit.amount),
        amountNpr: money2(credit.amountNpr),
        fxRate: credit.fxRate,
        fxSource: credit.fxSource,
        fxDate: credit.fxDate,
        documentDate: docDate,
        accountingDate: docDate,
      });
      const offset = await ledger.allocate(tx, w.scope, w.user, {
        debitItemId: debit.id,
        creditItemId: credit.id,
        amount: money2(credit.amount),
        accountingDate: docDate,
      });
      const { event } = await ledger.recordEvent(tx, w.scope, w.user, {
        sourceType: 'payment',
        sourceId: payment.id,
        event: 'payment_reversed',
        accountingDate: docDate,
        payload: {
          reason,
          creditItemId: credit.id,
          reversalItemId: debit.id,
          offsetAllocationId: offset.id,
          reversedAllocationIds: reversalAllocationIds,
          amount: money2(credit.amount),
          currency: credit.currency,
        },
      });
      await tx
        .update(payments)
        .set({ status: 'reversed', updatedAt: new Date() })
        .where(eq(payments.id, payment.id));
      return {
        reversalItemId: debit.id,
        offsetAllocationId: offset.id,
        reversalAllocationIds,
        eventId: event.id,
      };
    });
  };

  const issueCreditNote: LoaderHarness['issueCreditNote'] = async (w, originalId, d) => {
    const seq = (docSeq += 1);
    const number = `CN-H-${String(seq).padStart(5, '0')}`;
    let taxableVat = new Dec(0);
    let exempt = new Dec(0);
    let vat = new Dec(0);
    for (const line of d.lines) {
      const lineVat = new Dec(line.vat);
      const lineTaxable = new Dec(line.taxable);
      if (lineVat.gt(0)) taxableVat = taxableVat.plus(lineTaxable);
      else exempt = exempt.plus(lineTaxable);
      vat = vat.plus(lineVat);
    }
    const subtotal = taxableVat.plus(exempt);
    const total = subtotal.plus(vat);

    return withTx(db, w.scope, w.user, async (tx) => {
      const [original] = await tx
        .select()
        .from(invoices)
        .where(scoped(w.scope).where(invoices, eq(invoices.id, originalId)));
      if (!original || original.fxRate === null || original.amountNpr === null) {
        throw new Error(`original invoice ${originalId} not found or not issued`);
      }
      const [debitItem] = await tx
        .select()
        .from(openItems)
        .where(
          scoped(w.scope).where(
            openItems,
            and(eq(openItems.sourceType, 'tax_invoice'), eq(openItems.sourceId, originalId)),
          ),
        );
      if (!debitItem) throw new Error(`original invoice ${originalId} open item not found`);
      const [prior] = await tx
        .select({
          total: sql<string>`COALESCE(sum(${invoices.total}), 0)::text`,
          amountNpr: sql<string>`COALESCE(sum(${invoices.amountNpr}), 0)::text`,
        })
        .from(invoices)
        .where(
          scoped(w.scope).where(
            invoices,
            and(
              eq(invoices.originalInvoiceId, original.id),
              eq(invoices.kind, 'credit_note'),
              eq(invoices.status, 'issued'),
            ),
          ),
        );
      const creditedBefore = new Dec(prior?.total ?? '0');
      const creditedNprBefore = new Dec(prior?.amountNpr ?? '0');
      const amountNpr =
        d.amountNpr ??
        (original.currency === 'NPR'
          ? money2(total)
          : creditedBefore.plus(total).eq(original.total)
            ? money2(new Dec(original.amountNpr).minus(creditedNprBefore))
            : money2(
                creditNoteNpr({
                  originalTotal: new Dec(original.total),
                  originalNpr: new Dec(original.amountNpr),
                  creditedBefore,
                  creditedNprBefore,
                  noteTotal: total,
                }),
              ));

      const open = new Dec(
        (await ledger.openAmounts(tx, w.scope, [debitItem.id])).get(debitItem.id) ?? '0',
      );
      const needed = total.minus(open);
      const released: string[] = [];
      if (needed.gt(0)) {
        const livePaymentAllocs = await tx
          .select({
            id: openItemAllocations.id,
            creditItemId: openItemAllocations.creditItemId,
            amount: openItemAllocations.amount,
          })
          .from(openItemAllocations)
          .innerJoin(
            openItems,
            and(
              eq(openItems.tenantId, openItemAllocations.tenantId),
              eq(openItems.id, openItemAllocations.creditItemId),
            ),
          )
          .where(
            and(
              eq(openItemAllocations.tenantId, w.scope.tenantId),
              eq(openItemAllocations.organizationId, w.scope.organizationId),
              eq(openItemAllocations.debitItemId, debitItem.id),
              isNull(openItemAllocations.reversesAllocationId),
              eq(openItems.sourceType, 'payment'),
              notExists(
                tx
                  .select({ id: sql`1` })
                  .from(sql`app.open_item_allocations rev`)
                  .where(
                    sql`rev.tenant_id = ${openItemAllocations.tenantId} AND rev.reverses_allocation_id = ${openItemAllocations.id}`,
                  ),
              ),
            ),
          )
          .orderBy(desc(openItemAllocations.createdAt), desc(openItemAllocations.id));

        let freed = new Dec(0);
        let last: (typeof livePaymentAllocs)[number] | undefined;
        for (const alloc of livePaymentAllocs) {
          if (freed.gte(needed)) break;
          await ledger.reverseAllocation(tx, w.scope, w.user, {
            allocationId: alloc.id,
            reason: `credit note ${number}`,
            accountingDate: d.issueDate,
          });
          released.push(alloc.id);
          freed = freed.plus(alloc.amount);
          last = alloc;
        }
        if (freed.lt(needed) || !last) {
          throw new Error(`invoice ${originalId}: allocations do not cover credit note ${number}`);
        }
        const kept = freed.minus(needed);
        if (kept.gt(0)) {
          await ledger.allocate(tx, w.scope, w.user, {
            debitItemId: debitItem.id,
            creditItemId: last.creditItemId,
            amount: money2(kept),
            accountingDate: d.issueDate,
          });
        }
      }

      const [draft] = await tx
        .insert(invoices)
        .values({
          ...w.scope,
          kind: 'credit_note',
          customerPartyId: w.customerId,
          originalInvoiceId: original.id,
          noteReason: 'credit note harness',
          currency: original.currency,
          subtotal: money2(subtotal),
          discountAmount: '0.00',
          taxableVatAmount: money2(taxableVat),
          exemptAmount: money2(exempt),
          zeroRatedAmount: '0.00',
          taxAmount: money2(vat),
          total: money2(total),
          createdBy: w.user.id,
        })
        .returning({ id: invoices.id });
      const creditNoteId = draft!.id;
      await tx.insert(invoiceLines).values(
        d.lines.map((line, i) => ({
          ...w.scope,
          invoiceId: creditNoteId,
          lineNo: i + 1,
          description: `Credit line ${i + 1}`,
          supplyKind: line.supplyKind,
          uom: 'unit',
          quantity: '1.0000',
          unitPrice: money2(line.taxable),
          taxCodeId: new Dec(line.vat).gt(0) ? w.taxCodeCreditable : w.taxCodeExempt,
          gross: money2(line.taxable),
          discountAlloc: '0.00',
          taxable: money2(line.taxable),
        })),
      );
      await tx.execute(sql`
        UPDATE app.invoices
           SET status = 'issued',
               number = ${number},
               seq = ${seq},
               fiscal_year = '2083/84',
               issue_date = ${d.issueDate}::date,
               issue_date_bs = '2083-07-20',
               issued_at = now(),
               issued_by = ${w.user.id}::uuid,
               fx_rate = ${original.fxRate}::numeric,
               fx_source = ${original.fxSource},
               fx_date = ${original.fxDate}::date,
               amount_npr = ${amountNpr}::numeric,
               seller_snapshot = '{"legalName":"Techrida"}'::jsonb,
               buyer_snapshot = '{"legalName":"Himal Traders"}'::jsonb,
               content_hash = decode(repeat('ab', 32), 'hex')
         WHERE id = ${creditNoteId}::uuid`);
      const { item } = await ledger.openItem(tx, w.scope, w.user, {
        side: 'receivable',
        direction: 'credit',
        partyId: w.customerId,
        sourceType: 'credit_note',
        sourceId: creditNoteId,
        currency: original.currency,
        amount: money2(total),
        amountNpr,
        fxRate: original.fxRate,
        fxSource: original.fxSource,
        fxDate: original.fxDate,
        documentDate: d.issueDate,
        accountingDate: d.issueDate,
      });
      const { event } = await ledger.recordEvent(tx, w.scope, w.user, {
        sourceType: 'credit_note',
        sourceId: creditNoteId,
        event: 'credit_note_issued',
        accountingDate: d.issueDate,
        payload: {
          openItemId: item.id,
          number,
          originalInvoiceId: original.id,
          currency: original.currency,
          total: money2(total),
          taxAmount: money2(vat),
          amountNpr,
          fxRate: original.fxRate,
          issueDate: d.issueDate,
          releasedAllocationIds: released,
        },
      });
      await ledger.allocate(tx, w.scope, w.user, {
        debitItemId: debitItem.id,
        creditItemId: item.id,
        amount: money2(total),
        accountingDate: d.issueDate,
      });
      return { creditNoteId, openItemId: item.id, eventId: event.id, amountNpr };
    });
  };

  const approveBill: LoaderHarness['approveBill'] = async (w, d) => {
    const currency = d.currency ?? 'NPR';
    const fxRate =
      currency === 'NPR'
        ? '1.000000'
        : (d.rate ?? (currency === 'INR' ? '1.600000' : '133.470000'));
    const seq = (docSeq += 1);
    const number = `BILL-H-${String(seq).padStart(5, '0')}`;
    const vendorInvoiceNo = `VINV-${seq}`;
    let netTotal = new Dec(0);
    let vatTotal = new Dec(0);
    let tdsTotal = new Dec(0);
    for (const line of d.lines) {
      netTotal = netTotal.plus(line.net);
      vatTotal = vatTotal.plus(line.vat);
      tdsTotal = tdsTotal.plus(line.tds ?? '0.00');
    }
    const payableTotal = netTotal.plus(vatTotal).minus(tdsTotal);
    const payableTotalNpr =
      currency === 'NPR' ? payableTotal : toNpr(payableTotal, currency, fxRate);

    return withTx(db, w.scope, w.user, async (tx) => {
      const docRes = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${w.scope.tenantId}::uuid, ${w.scope.organizationId}::uuid, 'vendor_bill_intake', ${w.vendorId}::uuid)
        RETURNING id`);
      const documentId = docRes.rows[0]!.id;
      const [bill] = await tx
        .insert(vendorBills)
        .values({
          ...w.scope,
          kind: 'bill',
          number,
          vendorId: w.vendorId,
          vendorInvoiceNo,
          invoiceDate: d.invoiceDate,
          fiscalYear: '2083/84',
          currency,
          documentId,
          status: 'approved',
          matchStatus: 'not_required',
          netTotal: money2(netTotal),
          vatTotal: money2(vatTotal),
          tdsTotal: money2(tdsTotal),
          payableTotal: money2(payableTotal),
          withholdingCodeId: tdsTotal.gt(0) ? w.withholdingCodeId : null,
          fxRate,
          fxSource: currency === 'NPR' ? null : 'harness',
          fxDate: currency === 'NPR' ? null : d.invoiceDate,
          payableTotalNpr: money2(payableTotalNpr),
          enteredBy: w.user.id,
        })
        .returning({ id: vendorBills.id });
      const billId = bill!.id;
      await tx.insert(vendorBillLines).values(
        d.lines.map((line, i) => {
          const lineVat = new Dec(line.vat);
          const lineTds = new Dec(line.tds ?? '0.00');
          const taxCodeId = lineVat.gt(0)
            ? line.creditable === false
              ? w.taxCodeNonCreditable
              : w.taxCodeCreditable
            : w.taxCodeExempt;
          return {
            ...w.scope,
            vendorBillId: billId,
            lineNo: i + 1,
            description: `Bill line ${i + 1}`,
            accountId: line.accountId === undefined ? w.expenseAccountId : line.accountId,
            stockMatched: line.accountId === null,
            costCenterId: line.costCenterId ?? null,
            projectId: line.projectId ?? null,
            quantity: '1.0000',
            unitPrice: money2(line.net),
            netAmount: money2(line.net),
            taxCodeId,
            vatAmount: money2(lineVat),
            withholdingCodeId: lineTds.gt(0) ? w.withholdingCodeId : null,
            tdsAmount: money2(lineTds),
          };
        }),
      );
      const { item } = await ledger.openItem(tx, w.scope, w.user, {
        side: 'payable',
        direction: 'credit',
        partyId: w.vendorId,
        sourceType: 'vendor_bill',
        sourceId: billId,
        currency,
        amount: money2(payableTotal),
        amountNpr: money2(payableTotalNpr),
        fxRate,
        fxSource: currency === 'NPR' ? null : 'harness',
        fxDate: currency === 'NPR' ? null : d.invoiceDate,
        documentDate: d.invoiceDate,
        accountingDate: d.invoiceDate,
      });
      const { event } = await ledger.recordEvent(tx, w.scope, w.user, {
        sourceType: 'vendor_bill',
        sourceId: billId,
        event: 'vendor_bill_posted',
        accountingDate: d.invoiceDate,
        payload: {
          vendorPartyId: w.vendorId,
          currency,
          netTotal: money2(netTotal),
          vatTotal: money2(vatTotal),
          tdsTotal: money2(tdsTotal),
          payableTotal: money2(payableTotal),
          payableTotalNpr: money2(payableTotalNpr),
          fxRate,
          withholdingCodeId: tdsTotal.gt(0) ? w.withholdingCodeId : null,
          openItemId: item.id,
        },
      });
      return {
        billId,
        openItemId: item.id,
        eventId: event.id,
        payableTotal: money2(payableTotal),
      };
    });
  };

  const voidBill: LoaderHarness['voidBill'] = async (w, billId, voidDate) => {
    return withTx(db, w.scope, w.user, async (tx) => {
      const [bill] = await tx
        .select()
        .from(vendorBills)
        .where(scoped(w.scope).where(vendorBills, eq(vendorBills.id, billId)));
      if (!bill) throw new Error(`bill ${billId} not found`);
      const [credit] = await tx
        .select()
        .from(openItems)
        .where(
          scoped(w.scope).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, billId)),
          ),
        );
      if (!credit) throw new Error(`bill ${billId} open item not found`);
      const docDate = voidDate ?? bill.invoiceDate;
      const { item: debit } = await ledger.openItem(tx, w.scope, w.user, {
        side: 'payable',
        direction: 'debit',
        partyId: bill.vendorId,
        sourceType: 'vendor_debit_note',
        sourceId: bill.id,
        currency: bill.currency,
        amount: bill.payableTotal,
        amountNpr: bill.payableTotalNpr,
        fxRate: bill.fxRate,
        fxSource: bill.fxSource,
        fxDate: bill.fxDate,
        documentDate: docDate,
        accountingDate: docDate,
      });
      const allocation = await ledger.allocate(tx, w.scope, w.user, {
        debitItemId: debit.id,
        creditItemId: credit.id,
        amount: bill.payableTotal,
        accountingDate: docDate,
      });
      const { event } = await ledger.recordEvent(tx, w.scope, w.user, {
        sourceType: 'vendor_debit_note',
        sourceId: bill.id,
        event: 'vendor_debit_note_issued',
        accountingDate: docDate,
        payload: {
          vendorBillId: bill.id,
          debitItemId: debit.id,
          creditItemId: credit.id,
          allocationId: allocation.id,
          amount: bill.payableTotal,
          currency: bill.currency,
          reason: 'voided in harness',
        },
      });
      await tx
        .update(vendorBills)
        .set({
          status: 'voided',
          voidedBy: w.user.id,
          voidedAt: new Date(),
          voidReason: 'voided in harness',
          updatedAt: new Date(),
        })
        .where(eq(vendorBills.id, bill.id));
      return { debitItemId: debit.id, allocationId: allocation.id, eventId: event.id };
    });
  };

  const postAll: LoaderHarness['postAll'] = async (w) => {
    const events = await withTx(
      db,
      w.scope,
      systemActor('harness'),
      (tx) =>
        tx
          .select({ id: postingEvents.id })
          .from(postingEvents)
          .where(scoped(w.scope).where(postingEvents))
          .orderBy(asc(postingEvents.createdAt), asc(postingEvents.id)),
      READ_ONLY,
    );
    const out: Record<string, 'posted' | 'exception' | 'skipped'> = {};
    for (const evt of events) {
      out[evt.id] = await poster.postOne(w.scope, evt.id);
    }
    return out;
  };

  const tieOuts: LoaderHarness['tieOuts'] = async (w, asOf) => {
    return withTx(
      db,
      w.scope,
      systemActor('harness'),
      async (tx) => {
        const results = [];
        for (const check of tieOutRegistry.checks()) {
          const res = await check.run(tx, w.scope, asOf);
          const difference = money2(new Dec(res.left).minus(res.right));
          results.push({ key: check.key, label: check.label, ...res, difference });
        }
        return results;
      },
      READ_ONLY,
    );
  };

  const loadEvent = async (scope: TxScope, eventId: string) =>
    withTx(
      db,
      scope,
      systemActor('loader-harness'),
      async (tx) => {
        const [row] = await tx
          .select()
          .from(postingEvents)
          .where(scoped(scope).where(postingEvents, eq(postingEvents.id, eventId)));
        if (!row) throw new Error(`event ${eventId} not found`);
        const loader = loaders.loaderFor(row.event);
        if (!loader) throw new Error(`no loader for ${row.event}`);
        return loader.load(tx, scope, row);
      },
      READ_ONLY,
    );

  return {
    testDb,
    appPool,
    ownerPool,
    db,
    moduleRef,
    ledger,
    poster,
    preview,
    loaders,
    tieOutRegistry,
    newWorld,
    seedBooks,
    issueInvoice,
    verifyPayment,
    allocate,
    reversePayment,
    issueCreditNote,
    approveBill,
    voidBill,
    postAll,
    tieOuts,
    loadEvent,
    stop: async () => {
      await moduleRef.close();
      await appPool.end();
      await ownerPool.end();
      await testDb.drop();
    },
  };
}
