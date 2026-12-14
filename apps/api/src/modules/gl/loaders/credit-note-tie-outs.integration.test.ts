// Integration tests of purchase VAT and TDS tie-outs with credit notes and FX bills (P7 unit F15, T1 and T2)
// on a real Postgres (Testcontainers, needs Docker).
// Run: pnpm --filter @bos/api exec vitest run src/modules/gl/loaders/credit-note-tie-outs.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  approvalRequests,
  createCompanyBankAccount,
  createStaffUser,
  glAccountLinks,
  glAccounts,
  openItems,
  scoped,
} from '@bos/db';
import { ForbiddenException } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { withTx, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import {
  VENDOR_BILL_DOCUMENT_TYPE,
  VENDOR_BILL_WORKFLOW_SPEC,
} from '../../payables/bills/vendor-bill.rules';
import { VendorBillSubject } from '../../payables/bills/vendor-bill.subject';
import { VendorBillsService } from '../../payables/bills/vendor-bills.service';
import { VendorCreditNotesService } from '../../payables/bills/vendor-credit-notes.service';
import {
  PayoutDocumentOwnerPolicy,
  drizzlePayoutHeadLoader,
  drizzlePayoutProofFrozen,
} from '../../payouts/payout-owner.policy';
import { PayoutReadService } from '../../payouts/payout-read.service';
import { PayoutsService } from '../../payouts/payouts.service';
import { VendorPayeeHandler } from '../../payouts/vendor-payee.handler';
import { createLoaderHarness, type LoaderHarness } from './test/harness';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const now = new Date('2026-11-10T04:00:00Z');
let h: LoaderHarness;

beforeAll(async () => {
  h = await createLoaderHarness(drizzle);
});

afterAll(async () => {
  await h?.stop();
});

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

function makeActors(scope: TxScope, accts: string[], fin: string, founder: string) {
  const current: { userId: string; role: RoleKey } = { userId: accts[0]!, role: 'accountant' };
  const as = (userId: string, role: RoleKey) => {
    current.userId = userId;
    current.role = role;
  };
  const principalNow = (): Principal => ({
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [current.role],
    departmentId: null,
    status: 'active',
    grants: grantsOf(current.role),
  });
  const caller = {
    current: () => ({
      scope,
      actor: { kind: 'user' as const, id: current.userId, correlationId: 'cn-tie-out-corr' },
      principal: principalNow(),
    }),
  };
  const authz = {
    assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
      const d = can(principalNow(), action, ref);
      if (!d.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
      }
    },
  };
  const notify = {
    notifyUser: vi.fn(() => Promise.resolve(undefined)),
    notifyRole: vi.fn(() => Promise.resolve(undefined)),
  };
  const directory = {
    userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) =>
      Promise.resolve(role === 'accountant' ? accts : role === 'finance' ? [fin] : [founder]),
    ),
    resolve: vi.fn(),
    emailOf: vi.fn(() => Promise.resolve(null)),
  };
  return { as, caller, authz, notify, directory };
}

describe('credit note and FX tie-outs', () => {
  it('T1 tie-outs hold after a credit note', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);

    const { userId: uAcct } = await createStaffUser(h.appPool, {
      ...w.scope,
      idpOrgId: w.idpOrgId,
      roleKeys: ['accountant'],
    });
    const { userId: uAcct2 } = await createStaffUser(h.appPool, {
      ...w.scope,
      idpOrgId: w.idpOrgId,
      roleKeys: ['accountant'],
    });
    const { userId: uFounder } = await createStaffUser(h.appPool, {
      ...w.scope,
      idpOrgId: w.idpOrgId,
      roleKeys: ['founder'],
    });
    const uFin = w.user.id;

    const { as, caller, notify, directory } = makeActors(w.scope, [uAcct, uAcct2], uFin, uFounder);
    const audit = new AuditService(h.db);
    as(uFounder, 'founder');
    const admin = new ApprovalsAdminService(h.db, audit, caller, () => now);
    const adminPublisher = new ApprovalsAdminService(
      h.db,
      audit,
      asSecondPerson(caller),
      () => now,
    );
    await admin.createWorkflow({
      key: VENDOR_BILL_DOCUMENT_TYPE,
      name: 'Vendor bill',
      spec: VENDOR_BILL_WORKFLOW_SPEC,
    });
    await adminPublisher.publish(VENDOR_BILL_DOCUMENT_TYPE, 1, SKIP_LIVE_PUBLISHER_CHECK);

    const approvals = new ApprovalsService(h.db, audit, notify, directory, caller, () => now);
    const creditNotes = new VendorCreditNotesService(h.ledger);
    const subject = new VendorBillSubject(audit, () => now, h.ledger, creditNotes);
    approvals.registerSubject(subject);
    const billsService = new VendorBillsService(
      h.db,
      approvals,
      audit,
      new SettingsService(h.db),
      caller,
      () => now,
      h.ledger,
      new NumberingService(),
      undefined,
      creditNotes,
    );

    const bill = await h.approveBill(w, {
      invoiceDate: '2026-11-10',
      lines: [{ net: '1000.00', vat: '130.00', creditable: true, tds: '15.00' }],
    });

    const docRes = await withTx(h.db, w.scope, w.user, async (tx) => {
      const r = await tx.execute<{ id: string }>(sql`
        INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, 'vendor_bill_intake', ${w.vendorId})
        RETURNING id`);
      const docId = r.rows[0]!.id;
      await tx.execute(sql`
        INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
              declared_mime, size_bytes, storage_key, status)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${docId}, 1, 'cn.pdf',
                'application/pdf', 1024, ${`${w.scope.tenantId}/${randomUUID()}`}, 'clean')`);
      return docId;
    });

    as(uAcct, 'accountant');
    const note = await billsService.create(
      {
        vendorPartyId: w.vendorId,
        kind: 'vendor_credit_note',
        creditsBillId: bill.billId,
        vendorInvoiceNo: `CN-T1-${randomUUID().slice(0, 8)}`,
        invoiceDate: '2026-11-10',
        currency: 'NPR',
        documentId: docRes,
        lines: [
          {
            accountId: w.expenseAccountId,
            quantity: '1',
            unitPrice: '200.00',
            taxCodeId: w.taxCodeCreditable,
            tdsCodeId: w.withholdingCodeId,
          },
        ],
      },
      randomUUID(),
    );
    const submitted = await billsService.submit(note.id, randomUUID());
    const reqId = submitted.approvalRequestId!;
    const ver = async () =>
      (
        await withTx(h.db, w.scope, w.user, (tx) =>
          tx
            .select({ version: approvalRequests.version })
            .from(approvalRequests)
            .where(eq(approvalRequests.id, reqId)),
        )
      )[0]!.version;

    as(uAcct2, 'accountant');
    await approvals.act(reqId, { action: 'approve', expectedVersion: await ver() }, randomUUID());
    as(uFin, 'finance');
    await approvals.act(reqId, { action: 'approve', expectedVersion: await ver() }, randomUUID());

    const posted = await h.postAll(w);
    expect(Object.values(posted).every((s) => s === 'posted')).toBe(true);

    const results = await h.tieOuts(w, '2026-11-30');
    for (const key of ['T2', 'T5', 'T7', 'T8'] as const) {
      const row = results.find((r) => r.key === key);
      expect(row?.difference, `${key} diff`).toBe('0.00');
    }
    const t7 = results.find((r) => r.key === 'T7');
    expect(t7?.right).toBe('104.00');
  });

  it('T2 tie-outs hold for a USD bill paid at another rate', async () => {
    const w = await h.newWorld();
    await h.seedBooks(w);

    const { userId: uAcct } = await createStaffUser(h.appPool, {
      ...w.scope,
      idpOrgId: w.idpOrgId,
      roleKeys: ['accountant'],
    });
    const { userId: uFin2 } = await createStaffUser(h.appPool, {
      ...w.scope,
      idpOrgId: w.idpOrgId,
      roleKeys: ['finance'],
    });

    const usdBank = await createCompanyBankAccount(h.appPool, {
      ...w.scope,
      name: 'USD Bank',
      last4: 'USD8',
      currency: 'USD',
    });
    await withTx(h.db, w.scope, w.user, async (tx) => {
      const [bankGl] = await tx
        .insert(glAccounts)
        .values({
          ...w.scope,
          code: 'B-USD',
          name: 'USD Bank GL',
          type: 'asset',
          normalSide: 'debit',
          effectiveFrom: '2000-01-01',
        })
        .returning({ id: glAccounts.id });
      await tx.insert(glAccountLinks).values({
        ...w.scope,
        ownerType: 'company_bank_account',
        ownerId: usdBank.id,
        purpose: 'bank',
        glAccountId: bankGl!.id,
      });
    });

    const bill = await h.approveBill(w, {
      currency: 'USD',
      rate: '133.250000',
      invoiceDate: '2026-11-10',
      lines: [{ net: '100.00', vat: '13.00', creditable: true }],
    });

    const vendorBankId = randomUUID();
    const prId = randomUUID();
    const prLineId = randomUUID();
    const proofId = randomUUID();
    await withTx(h.db, w.scope, w.user, async (tx) => {
      await tx.execute(sql`
        INSERT INTO app.vendor_bank_accounts (id, tenant_id, vendor_id, bank_name, account_name,
              account_number_enc, account_fingerprint, last4, status, proposed_by, proposed_via)
        VALUES (${vendorBankId}, ${w.scope.tenantId}, ${w.vendorId}, 'Nabil Bank', 'Everest',
                decode('00', 'hex'), ${`fp-${randomUUID()}`}, '4321', 'proposed', ${uAcct}, 'staff')`);
      await tx.execute(sql`
        INSERT INTO app.payment_requests (id, tenant_id, organization_id, vendor_id, payment_type,
              currency, total_amount, from_bank_account_id, vendor_bank_account_id, bank_last4, status,
              requested_by)
        VALUES (${prId}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${w.vendorId}, 'settlement',
                'USD', 113.00, ${usdBank.id}, ${vendorBankId}, '4321', 'approved', ${uFin2})`);
      await tx.execute(sql`
        INSERT INTO app.payment_request_lines (id, tenant_id, organization_id, payment_request_id, line_no,
              open_item_id, amount)
        VALUES (${prLineId}, ${w.scope.tenantId}, ${w.scope.organizationId}, ${prId}, 1,
                ${bill.openItemId}, 113.00)`);
      await tx.execute(sql`
        INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id)
        VALUES (${proofId}, ${w.scope.tenantId}, ${w.scope.organizationId}, 'payout', ${prId})`);
      await tx.execute(sql`
        INSERT INTO app.document_versions (tenant_id, organization_id, document_id, version, filename,
              declared_mime, size_bytes, storage_key, status)
        VALUES (${w.scope.tenantId}, ${w.scope.organizationId}, ${proofId}, 1, 'slip.pdf',
                'application/pdf', 1024, ${`${w.scope.tenantId}/${randomUUID()}`}, 'clean')`);
    });

    const { as, caller, authz, notify } = makeActors(w.scope, [uAcct], w.user.id, uFin2);
    const audit = new AuditService(h.db);
    const docs = new DocumentsService(h.db, {} as never, {} as never, {} as never, authz, audit);
    docs.registerOwner(
      new PayoutDocumentOwnerPolicy(drizzlePayoutHeadLoader(h.db), drizzlePayoutProofFrozen(h.db)),
    );
    const payouts = new PayoutsService(
      h.db,
      audit,
      authz as unknown as AuthzService,
      caller,
      docs,
      new EventsService(),
      h.ledger,
      new MoneyService(h.db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
      notify as unknown as NotifyService,
      new NumberingService(),
      new PayoutReadService(h.db),
    );
    payouts.registerPayeeHandler(new VendorPayeeHandler(h.ledger));

    as(uAcct, 'accountant');
    const recorded = await payouts.record(
      {
        paymentRequestId: prId,
        method: 'bank_transfer',
        paidOn: '2026-11-10',
        fxRate: '135.000000',
        fxSource: 'Nepal Rastra Bank',
        fxDate: '2026-11-10',
        proofDocumentIds: [proofId],
        lines: [
          { sourceKind: 'payment_request_line', paymentRequestLineId: prLineId, amount: '113.00' },
        ],
      },
      randomUUID(),
    );
    as(w.user.id, 'finance');
    await payouts.confirmCommand(recorded.id, { expectedVersion: recorded.version }, randomUUID());

    const posted = await h.postAll(w);
    expect(Object.values(posted).every((s) => s === 'posted')).toBe(true);

    const results = await h.tieOuts(w, '2026-11-30');
    for (const key of ['T2', 'T5', 'T7', 'T8'] as const) {
      const row = results.find((r) => r.key === key);
      expect(row?.difference, `${key} diff`).toBe('0.00');
    }
    const [billItem] = await withTx(h.db, w.scope, w.user, (tx) =>
      tx
        .select()
        .from(openItems)
        .where(
          scoped(w.scope).where(
            openItems,
            and(eq(openItems.sourceType, 'vendor_bill'), eq(openItems.sourceId, bill.billId)),
          ),
        ),
    );
    expect(billItem?.amountNpr).toBe('15057.25');
  });
});
