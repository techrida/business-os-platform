import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import type { Permission, RecordEmployeePayoutBody, RoleKey, Scope } from '@bos/contracts';
import {
  createCompanyBankAccount,
  createParty,
  documentVersions,
  documents,
  employees,
  expensePaymentHandoffs,
  paymentRequests,
  payoutLines,
  payoutProofs,
  postingEvents,
  payouts,
  parties,
  scoped,
  vendorAccounts,
  vendorBankAccounts,
  vendors,
} from '@bos/db';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { peopleEventsVisibleTo } from '../../../platform/audit/people-redaction';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { FieldKeyring } from '../../../platform/config/config';
import { FieldCipher } from '../../../platform/crypto/field-cipher';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { buildServices, fakeCaller, HR_GRANTS } from '../../employees/structure/test/harness';
import { BankTieOut } from '../../bank/bank-tie-out';
import {
  claimHandoffs,
  httpErrorOf,
  setUp,
  type ExpenseApprovalHarness,
} from '../../expenses/test/approval-harness';
import { LedgerService } from '../../ledger/ledger.service';
import { createLoaderHarness, type LoaderHarness, type World } from '../../gl/loaders/test/harness';
import { createUnifiedGlWorld } from '../../payables/bills/stock-match/test/unified-world';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsService } from '../payouts.service';
import { EmployeePayeeHandler } from './employee-payee.handler';
import { employeePostingEvent } from './employee-payout.rules';
import { EmployeePayoutsService } from './employee-payouts.service';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 180_000 });

const BANK_NUMBER = '001234567890';
const TEST_DAY = '2026-12-07';
const fixedNow = () => new Date('2026-12-07T06:00:00Z');
const ledger = new LedgerService();

let h: ExpenseApprovalHarness;
let db: Db;
let nprBankAccountId: string;
let usdBankAccountId: string;
let employeeBankAccounts: EmployeeBankAccountsService;
let employeeServices: ReturnType<typeof buildServices>;
let cipher: FieldCipher;

beforeAll(async () => {
  h = await setUp((options) => drizzle(options), { captureNotifications: true });
  db = h.db;

  nprBankAccountId = (
    await createCompanyBankAccount(h.world.appPool, {
      ...h.scope,
      name: 'Operating',
      last4: 'OPA1',
    })
  ).id;
  usdBankAccountId = (
    await createCompanyBankAccount(h.world.appPool, {
      ...h.scope,
      name: 'Foreign currency',
      currency: 'USD',
      last4: 'US12',
    })
  ).id;

  const hrCaller = fakeCaller(h.world, HR_GRANTS);
  employeeServices = buildServices(h.world, hrCaller);
  cipher = new FieldCipher(
    new FieldKeyring('f16-test', 'f16-test', new Map([['f16-test', randomBytes(32)]])),
  );
  employeeBankAccounts = new EmployeeBankAccountsService(
    db,
    hrCaller,
    cipher,
    h.audit,
    employeeServices.employees,
  );
  await employeeBankAccounts.create(
    h.E.employee,
    {
      bankName: 'Nabil Bank',
      branch: 'Thamel',
      accountName: 'Anita Break',
      accountNumber: BANK_NUMBER,
      isPrimary: true,
    },
    randomUUID(),
  );
});

afterAll(async () => {
  await h?.done();
});

function employeePayoutServicesAs(userId: string, role: RoleKey, principalOverride?: Principal) {
  const principal = principalOverride ?? h.principalFor(userId, role);
  const caller = {
    current: () => ({
      scope: h.scope,
      actor: { kind: 'user' as const, id: userId, correlationId: `f16:${randomUUID()}` },
      principal,
    }),
  };
  const authz = {
    assert: (action: Parameters<typeof can>[1], ref?: Parameters<typeof can>[2]) => {
      const decision = can(principal, action, ref);
      if (!decision.allowed) {
        throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden' });
      }
    },
  };
  const documentsService = new DocumentsService(
    db,
    {} as never,
    {} as never,
    {} as never,
    authz,
    h.audit,
  );
  const payoutRead = new PayoutReadService(db);
  const notify = h.notify as unknown as NotifyService;
  const payoutsService = new PayoutsService(
    db,
    h.audit,
    authz as unknown as AuthzService,
    caller,
    documentsService,
    new EventsService(),
    ledger,
    new MoneyService(db, { get: () => Promise.resolve(7) } as unknown as SettingsService),
    notify,
    new NumberingService(),
    payoutRead,
  );
  payoutsService.registerPayeeHandler(
    new EmployeePayeeHandler(ledger, h.payout, employeeServices.employees, fixedNow),
  );
  return {
    employeePayouts: new EmployeePayoutsService(
      db,
      caller,
      h.audit,
      documentsService,
      notify,
      h.payout,
      employeeBankAccounts,
      payoutsService,
      payoutRead,
    ),
    payouts: payoutsService,
  };
}

function principalWithGrants(
  userId: string,
  role: RoleKey,
  grants: readonly (readonly [Permission, Scope])[],
): Principal {
  return { ...h.principalFor(userId, role), grants: new Map<Permission, Scope>(grants) };
}

function employeePayoutsAs(userId: string, role: RoleKey): EmployeePayoutsService {
  return employeePayoutServicesAs(userId, role).employeePayouts;
}

async function approvedClaimHandoff() {
  const claim = await h.submittedClaim();
  if (!claim.approvalRequestId) throw new Error('Expected the claim approval request.');
  await h.decideAll(claim.approvalRequestId);
  const [handoff] = await claimHandoffs(h, claim.id);
  if (!handoff) throw new Error('Expected the approved claim handoff.');
  return { claim, handoff };
}

async function openHandoff(
  employeeId: string,
  kind:
    | 'expense_reimbursement'
    | 'advance_disbursement'
    | 'advance_refund_due'
    | 'advance_payroll_recovery' = 'expense_reimbursement',
  amountNpr = '250.00',
): Promise<string> {
  const [row] = await h.read((tx) =>
    tx
      .insert(expensePaymentHandoffs)
      .values({
        ...h.scope,
        kind,
        sourceType: kind === 'expense_reimbursement' ? 'expense_claim' : 'travel_advance',
        sourceId: randomUUID(),
        employeeId,
        direction:
          kind === 'advance_refund_due' || kind === 'advance_payroll_recovery'
            ? 'collect_from_employee'
            : 'pay_employee',
        amountNpr,
        status: 'open',
      })
      .returning({ id: expensePaymentHandoffs.id }),
  );
  if (!row) throw new Error('Expected an inserted handoff.');
  return row.id;
}

async function proofForEmployee(employeeId: string): Promise<string> {
  const [document] = await h.read((tx) =>
    tx
      .insert(documents)
      .values({
        ...h.scope,
        ownerType: 'employee_payout',
        ownerId: employeeId,
      })
      .returning({ id: documents.id }),
  );
  if (!document) throw new Error('Expected an inserted proof document.');
  await h.read((tx) =>
    tx.insert(documentVersions).values({
      ...h.scope,
      documentId: document.id,
      version: 1,
      filename: 'transfer.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: 1024,
      storageKey: `${h.scope.tenantId}/${randomUUID()}`,
      status: 'clean',
    }),
  );
  return document.id;
}

let vendorPanSeq = 0;
async function vendorPayoutFixture(status: 'recorded' | 'confirmed' = 'recorded') {
  const { partyId } = await createParty(h.world.appPool, {
    tenantId: h.scope.tenantId,
    kind: 'vendor',
    organizationId: h.scope.organizationId,
  });
  const legalName = `F16 vendor ${partyId.slice(0, 8)}`;
  const pan = String(800_000_000 + (vendorPanSeq += 1));

  await h.read(async (tx) => {
    await tx.update(parties).set({ legalName, panVatNo: pan }).where(eq(parties.id, partyId));
    await tx.insert(vendors).values({
      id: partyId,
      tenantId: h.scope.tenantId,
      status: 'approved',
      createdBy: h.U.accountant,
      approvedBy: h.U.finance,
    });
    await tx.insert(vendorAccounts).values({ ...h.scope, vendorId: partyId, active: true });
  });

  const [bank] = await h.read((tx) =>
    tx
      .insert(vendorBankAccounts)
      .values({
        tenantId: h.scope.tenantId,
        vendorId: partyId,
        bankName: 'Test Bank',
        accountName: legalName,
        accountNumberEnc: Buffer.from([0]),
        accountFingerprint: `f16-${randomUUID()}`,
        last4: '4321',
        status: 'proposed',
        proposedBy: h.U.accountant,
        proposedVia: 'staff',
      })
      .returning({ id: vendorBankAccounts.id }),
  );
  if (!bank) throw new Error('Expected an inserted vendor bank account.');

  const [request] = await h.read((tx) =>
    tx
      .insert(paymentRequests)
      .values({
        ...h.scope,
        vendorId: partyId,
        paymentType: 'settlement',
        currency: 'NPR',
        totalAmount: '250.00',
        fromBankAccountId: nprBankAccountId,
        vendorBankAccountId: bank.id,
        bankLast4: '4321',
        status: 'approved',
        requestedBy: h.U.accountant,
      })
      .returning({ id: paymentRequests.id }),
  );
  if (!request) throw new Error('Expected an inserted payment request.');

  const seq = 90_000 + vendorPanSeq;
  const result = await h.read(async (tx) => {
    const [payout] = await tx
      .insert(payouts)
      .values({
        ...h.scope,
        payeeKind: 'vendor',
        vendorId: partyId,
        paymentRequestId: request.id,
        direction: 'pay',
        method: 'bank_transfer',
        fromBankAccountId: nprBankAccountId,
        currency: 'NPR',
        amount: '250.00',
        paidOn: TEST_DAY,
        bankReference: `F16-VENDOR-${randomUUID()}`,
        status: 'recorded',
        recordedBy: h.U.accountant,
      })
      .returning({ id: payouts.id });
    if (!payout) throw new Error('Expected an inserted vendor payout.');

    const [line] = await tx
      .insert(payoutLines)
      .values({
        ...h.scope,
        payoutId: payout.id,
        lineNo: 1,
        sourceKind: 'advance',
        amount: '250.00',
      })
      .returning({ id: payoutLines.id });
    if (!line) throw new Error('Expected an inserted vendor payout line.');
    if (status === 'confirmed') {
      await tx
        .update(payouts)
        .set({
          status: 'confirmed',
          number: `PV-F16-${String(seq).padStart(5, '0')}`,
          seq,
          fiscalYear: '2083/84',
          confirmedBy: h.U.finance,
          confirmedAt: fixedNow(),
          fxRate: '1.000000',
          amountNpr: '250.00',
        })
        .where(eq(payouts.id, payout.id));
    }
    return { payoutId: payout.id, lineId: line.id };
  });

  return { ...result, vendorId: partyId, legalName };
}

const bodyFor = (
  handoffIds: string[],
  over: Partial<RecordEmployeePayoutBody> = {},
): RecordEmployeePayoutBody => ({
  handoffIds,
  method: 'bank_transfer',
  fromBankAccountId: nprBankAccountId,
  paidOn: TEST_DAY,
  ...over,
});

const payoutCount = async () =>
  h.read(async (tx) => {
    const [row] = await tx.select({ total: count() }).from(payouts);
    return row?.total ?? 0;
  });

const responseOf = (error: Error) =>
  error instanceof HttpException ? (error.getResponse() as { code?: string; reason?: string }) : {};

describe('EmployeePayoutsService list and record', () => {
  it('I1 lists open reimbursements with name, amount and last four; leaves payroll recoveries out', async () => {
    const { claim } = await approvedClaimHandoff();
    const recoveryId = await openHandoff(h.E.employee, 'advance_payroll_recovery', '88.00');
    const { handoff: completed } = await approvedClaimHandoff();
    await h.read((tx) => h.payout.markPicked(tx, h.scope, completed.id, randomUUID()));
    await h.read((tx) =>
      h.payout.markDone(tx, h.scope, completed.id, { reference: 'DONE-1', doneAt: fixedNow() }),
    );

    const result = await employeePayoutsAs(h.U.accountant, 'accountant').list({
      limit: 200,
      offset: 0,
    });

    expect(result.total).toBe(1);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      kind: 'expense_reimbursement',
      sourceNumber: claim.number,
      employeeId: h.E.employee,
      employeeName: 'Anita Break',
      direction: 'pay',
      amountNpr: '1500.00',
      status: 'open',
      payoutId: null,
      bankLast4: '7890',
    });
    expect(result.rows[0]?.handoffId).not.toBe(recoveryId);
    expect(JSON.stringify(result.rows)).not.toContain(BANK_NUMBER);

    const denied = await httpErrorOf(
      employeePayoutsAs(h.U.employee, 'operations_officer').list({ limit: 200, offset: 0 }),
    );
    expect(denied.getStatus()).toBe(403);
    expect(responseOf(denied)).toMatchObject({ code: 'forbidden' });
  });

  it('I2 records one payment for the employee and marks the handoff picked; the same key returns the same payment', async () => {
    const { handoff } = await approvedClaimHandoff();
    const proofDocumentId = await proofForEmployee(h.E.employee);
    const service = employeePayoutsAs(h.U.accountant, 'accountant');
    const body = bodyFor([handoff.id], {
      bankReference: 'TRX-1',
      proofDocumentIds: [proofDocumentId],
    });
    const key = randomUUID();

    const first = await service.record(body, key);
    const replay = await service.record(body, key);

    expect(first).toMatchObject({
      payeeKind: 'employee',
      employeeId: h.E.employee,
      direction: 'pay',
      payeeBankLast4: '7890',
      amount: '1500.00',
      status: 'recorded',
      proofDocumentIds: [proofDocumentId],
    });
    expect(first.id).toBe(replay.id);
    expect(
      await h.read((tx) => tx.select().from(payouts).where(eq(payouts.id, first.id))),
    ).toHaveLength(1);
    expect(
      await h.read((tx) => tx.select().from(payoutLines).where(eq(payoutLines.payoutId, first.id))),
    ).toMatchObject([{ sourceKind: 'people_handoff', handoffId: handoff.id }]);
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoff.id)),
      ),
    ).toMatchObject([{ status: 'picked', financeRefId: first.id }]);
    expect(
      await h.read((tx) =>
        tx.select().from(payoutProofs).where(eq(payoutProofs.payoutId, first.id)),
      ),
    ).toMatchObject([{ documentId: proofDocumentId }]);
  });

  it('I3 refuses a picked item, mixed employees or directions, a missing employee account and a USD account', async () => {
    const service = employeePayoutsAs(h.U.accountant, 'accountant');

    const pickedId = await openHandoff(h.E.employee);
    const pickedPayout = await service.record(bodyFor([pickedId]), randomUUID());
    let before = await payoutCount();
    const pickedError = await httpErrorOf(service.record(bodyFor([pickedId]), randomUUID()));
    expect(pickedError.getStatus()).toBe(409);
    expect(responseOf(pickedError)).toMatchObject({ code: 'HANDOFF_NOT_OPEN' });
    expect(await payoutCount()).toBe(before);
    expect(pickedPayout.status).toBe('recorded');

    const reimbursement = await openHandoff(h.E.employee);
    const refundDue = await openHandoff(h.E.employee, 'advance_refund_due');
    before = await payoutCount();
    const directionError = await httpErrorOf(
      service.record(bodyFor([reimbursement, refundDue]), randomUUID()),
    );
    expect(directionError.getStatus()).toBe(422);
    expect(responseOf(directionError)).toMatchObject({ code: 'PAYOUT_LINES_INVALID' });
    expect(await payoutCount()).toBe(before);

    const anotherEmployee = await openHandoff(h.E.other);
    const employeeError = await httpErrorOf(
      service.record(bodyFor([reimbursement, anotherEmployee]), randomUUID()),
    );
    expect(employeeError.getStatus()).toBe(422);
    expect(responseOf(employeeError)).toMatchObject({ code: 'PAYOUT_LINES_INVALID' });
    expect(await payoutCount()).toBe(before);

    const noBank = await openHandoff(h.E.other);
    const missingAccountError = await httpErrorOf(service.record(bodyFor([noBank]), randomUUID()));
    expect(missingAccountError.getStatus()).toBe(409);
    expect(responseOf(missingAccountError)).toMatchObject({
      code: 'EMPLOYEE_BANK_ACCOUNT_MISSING',
    });
    expect(await payoutCount()).toBe(before);

    const cashPayout = await service.record(bodyFor([noBank], { method: 'cash' }), randomUUID());
    expect(cashPayout.status).toBe('recorded');
    before = await payoutCount();

    const usdHandoff = await openHandoff(h.E.employee);
    const currencyError = await httpErrorOf(
      service.record(bodyFor([usdHandoff], { fromBankAccountId: usdBankAccountId }), randomUUID()),
    );
    expect(currencyError.getStatus()).toBe(409);
    expect(responseOf(currencyError)).toMatchObject({ code: 'PAYOUT_ACCOUNT_CURRENCY' });
    expect(await payoutCount()).toBe(before);
  });
});

const postingEventsFor = (sourceId: string) =>
  h.read((tx) =>
    tx
      .select()
      .from(postingEvents)
      .where(
        and(eq(postingEvents.sourceType, 'employee_payout'), eq(postingEvents.sourceId, sourceId)),
      ),
  );

describe('EmployeePayoutsService confirm, reverse and pay again', () => {
  it('I4 a second person confirms; People claim shows paid and one posting event is written', async () => {
    const { claim, handoff } = await approvedClaimHandoff();
    const recorderPrincipal = principalWithGrants(h.U.accountant, 'accountant', [
      ['payables.payout.confirm', 'all'],
      ['expense.read', 'all'],
    ]);
    const recorder = employeePayoutServicesAs(h.U.accountant, 'accountant', recorderPrincipal);
    const recorded = await recorder.employeePayouts.record(
      bodyFor([handoff.id], {
        bankReference: 'TRX-I4',
        proofDocumentIds: [await proofForEmployee(h.E.employee)],
      }),
      randomUUID(),
    );

    const recorderConfirm = await httpErrorOf(
      recorder.payouts.confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(recorderConfirm.getStatus()).toBe(403);
    expect(responseOf(recorderConfirm)).toMatchObject({ reason: 'separation_of_duties' });
    expect(
      await h.read((tx) => tx.select().from(payouts).where(eq(payouts.id, recorded.id))),
    ).toMatchObject([{ status: 'recorded' }]);

    const confirmer = employeePayoutServicesAs(h.U.finance, 'finance').payouts;
    const confirmKey = randomUUID();
    const confirmed = await confirmer.confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      confirmKey,
    );
    const replay = await confirmer.confirmCommand(recorded.id, { expectedVersion: 1 }, confirmKey);

    expect(confirmed).toMatchObject({
      status: 'confirmed',
      confirmedBy: h.U.finance,
      amountNpr: '1500.00',
    });
    expect(confirmed.number).toMatch(/^PV-.+-\d{5}$/);
    expect(replay).toEqual(confirmed);
    expect(await h.row(claim.id)).toMatchObject({ status: 'paid' });
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoff.id)),
      ),
    ).toMatchObject([{ status: 'done', financeRefId: recorded.id, financeReference: 'TRX-I4' }]);

    const events = await postingEventsFor(recorded.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: 'finance.employee_payout.confirmed',
      sourceType: 'employee_payout',
      payload: {
        party: { kind: 'employee', id: h.E.employee },
        components: [
          {
            key: 'reimbursement',
            amount: '1500.00',
            amountNpr: '1500.00',
            link: { ownerType: 'company_bank_account', ownerId: nprBankAccountId },
            dims: { employeeId: h.E.employee },
          },
        ],
      },
    });
  });

  it('I5 reverses a bounced payment, reopens the handoff and pays it again idempotently', async () => {
    const { handoff } = await approvedClaimHandoff();
    const recorder = employeePayoutServicesAs(h.U.accountant, 'accountant');
    const confirmer = employeePayoutServicesAs(h.U.finance, 'finance').payouts;
    const firstRecordKey = randomUUID();
    const first = await recorder.employeePayouts.record(
      bodyFor([handoff.id], {
        bankReference: 'TRX-I5-1',
        proofDocumentIds: [await proofForEmployee(h.E.employee)],
      }),
      firstRecordKey,
    );
    const firstReplay = await recorder.employeePayouts.record(
      bodyFor([handoff.id], {
        bankReference: 'TRX-I5-1',
        proofDocumentIds: [first.proofDocumentIds[0]!],
      }),
      firstRecordKey,
    );
    expect(firstReplay.id).toBe(first.id);

    const firstConfirmKey = randomUUID();
    const confirmed = await confirmer.confirmCommand(
      first.id,
      { expectedVersion: 1 },
      firstConfirmKey,
    );
    expect(
      await confirmer.confirmCommand(first.id, { expectedVersion: 1 }, firstConfirmKey),
    ).toEqual(confirmed);

    const reversalKey = randomUUID();
    const reverseBody = { expectedVersion: confirmed.version, reason: 'Bounced' };
    const reversed = await confirmer.reverseCommand(first.id, reverseBody, reversalKey);
    expect(await confirmer.reverseCommand(first.id, reverseBody, reversalKey)).toEqual(reversed);
    expect(reversed.status).toBe('reversed');
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoff.id)),
      ),
    ).toMatchObject([{ status: 'open', reopenCount: 1 }]);

    const firstEvents = await postingEventsFor(first.id);
    expect(firstEvents).toHaveLength(2);
    expect(firstEvents.map((event) => event.event).sort()).toEqual([
      'finance.employee_payout.confirmed',
      'finance.employee_payout.reversed',
    ]);
    expect(
      firstEvents.find((event) => event.event === 'finance.employee_payout.reversed')?.payload,
    ).toMatchObject({
      reverses: {
        sourceType: 'employee_payout',
        sourceId: first.id,
        eventType: 'finance.employee_payout.confirmed',
      },
    });

    const secondRecordKey = randomUUID();
    const secondBody = bodyFor([handoff.id], {
      bankReference: 'TRX-I5-2',
      proofDocumentIds: [await proofForEmployee(h.E.employee)],
    });
    const second = await recorder.employeePayouts.record(secondBody, secondRecordKey);
    expect(await recorder.employeePayouts.record(secondBody, secondRecordKey)).toMatchObject({
      id: second.id,
    });
    const secondConfirmKey = randomUUID();
    const confirmedAgain = await confirmer.confirmCommand(
      second.id,
      { expectedVersion: 1 },
      secondConfirmKey,
    );
    expect(
      await confirmer.confirmCommand(second.id, { expectedVersion: 1 }, secondConfirmKey),
    ).toEqual(confirmedAgain);
    expect(confirmedAgain.status).toBe('confirmed');
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoff.id)),
      ),
    ).toMatchObject([{ status: 'done', reopenCount: 1, financeRefId: second.id }]);
    expect(await postingEventsFor(second.id)).toHaveLength(1);
    expect(
      (await postingEventsFor(first.id)).length + (await postingEventsFor(second.id)).length,
    ).toBe(3);
  });
});

describe('EmployeePayoutsService reject and withdraw release', () => {
  it('I6 reject and withdraw release the handoff without posting', async () => {
    const { handoff } = await approvedClaimHandoff();
    const recorder = employeePayoutServicesAs(h.U.accountant, 'accountant');
    const reviewer = employeePayoutServicesAs(h.U.finance, 'finance').payouts;
    const first = await recorder.employeePayouts.record(
      bodyFor([handoff.id], {
        bankReference: 'TRX-I6-1',
        proofDocumentIds: [await proofForEmployee(h.E.employee)],
      }),
      randomUUID(),
    );

    const rejected = await reviewer.reject(
      first.id,
      { expectedVersion: 1, reason: 'Wrong amount' },
      randomUUID(),
    );
    expect(rejected).toMatchObject({ status: 'rejected', rejectionReason: 'Wrong amount' });
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoff.id)),
      ),
    ).toMatchObject([{ status: 'open' }]);
    expect(await postingEventsFor(first.id)).toHaveLength(0);

    const second = await recorder.employeePayouts.record(
      bodyFor([handoff.id], {
        bankReference: 'TRX-I6-2',
        proofDocumentIds: [await proofForEmployee(h.E.employee)],
      }),
      randomUUID(),
    );
    const withdrawn = await recorder.payouts.withdraw(
      second.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(withdrawn.status).toBe('withdrawn');
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoff.id)),
      ),
    ).toMatchObject([{ status: 'open' }]);
    expect(await postingEventsFor(second.id)).toHaveLength(0);
  });
});

describe('EmployeePayoutsService privacy', () => {
  it('I7 two recorders racing for one handoff produce one payout', async () => {
    const handoffId = await openHandoff(h.E.employee);
    const before = await payoutCount();
    const first = employeePayoutsAs(h.U.accountant, 'accountant');
    const second = employeePayoutsAs(h.U.accountant2, 'accountant');
    const results = await Promise.allSettled([
      first.record(
        bodyFor([handoffId], { proofDocumentIds: [await proofForEmployee(h.E.employee)] }),
        randomUUID(),
      ),
      second.record(
        bodyFor([handoffId], { proofDocumentIds: [await proofForEmployee(h.E.employee)] }),
        randomUUID(),
      ),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status).toBe('rejected');
    if (rejected?.status === 'rejected') {
      expect(rejected.reason).toBeInstanceOf(HttpException);
      if (rejected.reason instanceof HttpException) {
        expect(rejected.reason.getStatus()).toBe(409);
        expect(['HANDOFF_NOT_OPEN', 'handoff_already_picked']).toContain(
          responseOf(rejected.reason).code,
        );
      }
    }
    expect(await payoutCount()).toBe(before + 1);
  });

  it('I8 a caller without expense.read at all cannot see or confirm an employee payout', async () => {
    const vendor = await vendorPayoutFixture();
    const handoffId = await openHandoff(h.E.employee);
    const recorded = await employeePayoutsAs(h.U.accountant, 'accountant').record(
      bodyFor([handoffId], { proofDocumentIds: [await proofForEmployee(h.E.employee)] }),
      randomUUID(),
    );
    const principal = principalWithGrants(h.U.finance, 'finance', [
      ['payables.payout.confirm', 'all'],
      ['expense.read', 'own'],
    ]);
    const restricted = employeePayoutServicesAs(h.U.finance, 'finance', principal).payouts;

    const listed = await restricted.list({ limit: 100, offset: 0 });
    expect(listed.rows.map((row) => row.id)).toEqual([vendor.payoutId]);

    const detailError = await httpErrorOf(restricted.get(recorded.id));
    expect(detailError.getStatus()).toBe(404);
    const confirmError = await httpErrorOf(
      restricted.confirmCommand(recorded.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(confirmError.getStatus()).toBe(404);
    expect(
      await h.read((tx) => tx.select().from(payouts).where(eq(payouts.id, recorded.id))),
    ).toMatchObject([{ status: 'recorded' }]);
  });

  it('I9 an audit-only reader sees vendor payout rows but not employee payout rows', async () => {
    const vendor = await vendorPayoutFixture('confirmed');
    const { handoff } = await approvedClaimHandoff();
    const recorded = await employeePayoutsAs(h.U.accountant, 'accountant').record(
      bodyFor([handoff.id], {
        bankReference: 'TRX-I9',
        proofDocumentIds: [await proofForEmployee(h.E.employee)],
      }),
      randomUUID(),
    );
    const confirmed = await employeePayoutServicesAs(h.U.finance, 'finance').payouts.confirmCommand(
      recorded.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(confirmed.status).toBe('confirmed');
    const [employeeLine] = await h.read((tx) =>
      tx
        .select({ id: payoutLines.id })
        .from(payoutLines)
        .where(eq(payoutLines.payoutId, recorded.id)),
    );
    if (!employeeLine) throw new Error('Expected the employee payout line.');

    const payoutEvents = await h.audit.list(h.scope, { entityType: 'payouts', limit: 500 });
    const lineEvents = await h.audit.list(h.scope, { entityType: 'payout_lines', limit: 500 });
    const auditOnly = principalWithGrants(h.U.management, 'management', [['audit.read', 'all']]);
    const peopleReader = principalWithGrants(h.U.management, 'management', [
      ['audit.read', 'all'],
      ['expense.read', 'all'],
    ]);
    const visiblePayouts = peopleEventsVisibleTo(auditOnly, payoutEvents);
    const visibleLines = peopleEventsVisibleTo(auditOnly, lineEvents);

    expect(visiblePayouts.some((event) => event.entityId === vendor.payoutId)).toBe(true);
    expect(visiblePayouts.some((event) => event.entityId === recorded.id)).toBe(false);
    expect(visibleLines.some((event) => event.entityId === vendor.lineId)).toBe(true);
    expect(visibleLines.some((event) => event.entityId === employeeLine.id)).toBe(false);
    expect(peopleEventsVisibleTo(peopleReader, payoutEvents)).toEqual(payoutEvents);
    expect(peopleEventsVisibleTo(peopleReader, lineEvents)).toEqual(lineEvents);
  });
});

describe('EmployeePayoutsService proofs', () => {
  it('I10 an employee proof links to one payment only', async () => {
    const handoffId = await openHandoff(h.E.employee);
    const recorder = employeePayoutServicesAs(h.U.accountant, 'accountant');
    const proofDocumentId = await proofForEmployee(h.E.employee);
    const first = await recorder.employeePayouts.record(
      bodyFor([handoffId], { proofDocumentIds: [proofDocumentId] }),
      randomUUID(),
    );

    const withdrawn = await recorder.payouts.withdraw(
      first.id,
      { expectedVersion: 1 },
      randomUUID(),
    );
    expect(withdrawn.status).toBe('withdrawn');
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoffId)),
      ),
    ).toMatchObject([{ status: 'open' }]);

    const beforeReuse = await payoutCount();
    const reusedProof = await httpErrorOf(
      recorder.employeePayouts.record(
        bodyFor([handoffId], { proofDocumentIds: [proofDocumentId] }),
        randomUUID(),
      ),
    );
    expect(reusedProof.getStatus()).toBe(422);
    expect(responseOf(reusedProof)).toMatchObject({ code: 'PAYOUT_PROOF_INVALID' });
    expect(await payoutCount()).toBe(beforeReuse);
    expect(
      await h.read((tx) =>
        tx.select().from(expensePaymentHandoffs).where(eq(expensePaymentHandoffs.id, handoffId)),
      ),
    ).toMatchObject([{ status: 'open' }]);

    const freshProofDocumentId = await proofForEmployee(h.E.employee);
    const second = await recorder.employeePayouts.record(
      bodyFor([handoffId], { proofDocumentIds: [freshProofDocumentId] }),
      randomUUID(),
    );
    expect(second.id).not.toBe(first.id);
    expect(
      await h.read((tx) =>
        tx.select().from(payoutProofs).where(eq(payoutProofs.documentId, proofDocumentId)),
      ),
    ).toMatchObject([{ payoutId: first.id, documentId: proofDocumentId }]);
    expect(
      await h.read((tx) =>
        tx.select().from(payoutProofs).where(eq(payoutProofs.documentId, freshProofDocumentId)),
      ),
    ).toMatchObject([{ payoutId: second.id, documentId: freshProofDocumentId }]);
  });
});

let bankTieOutHarness: LoaderHarness;
let bankTieOutWorld: World;

describe('bank tie-out', () => {
  beforeAll(async () => {
    bankTieOutHarness = await createLoaderHarness(drizzle);
    bankTieOutWorld = await createUnifiedGlWorld(bankTieOutHarness);
    await bankTieOutHarness.seedBooks(bankTieOutWorld);
    bankTieOutHarness.tieOutRegistry.register(new BankTieOut().check());
  }, 180_000);

  afterAll(async () => {
    await bankTieOutHarness?.stop();
  }, 180_000);

  it('I11 T9 counts a confirmed employee payment once', async () => {
    const employeeId = randomUUID();
    const handoffId = randomUUID();
    const payoutId = randomUUID();
    const paidOn = '2026-12-16';

    const eventId = await withTx(
      bankTieOutHarness.db,
      bankTieOutWorld.scope,
      systemActor('f16-bank-tie-out-test'),
      async (tx) => {
        await tx.insert(employees).values({
          ...bankTieOutWorld.scope,
          id: employeeId,
          employeeNo: `F16-${employeeId.slice(0, 8)}`,
          legalName: 'T9 Test Employee',
          status: 'active',
        });
        await tx.insert(expensePaymentHandoffs).values({
          ...bankTieOutWorld.scope,
          id: handoffId,
          kind: 'expense_reimbursement',
          sourceType: 'expense_claim',
          sourceId: randomUUID(),
          employeeId,
          direction: 'pay_employee',
          amountNpr: '1500.00',
          status: 'done',
          financeRefId: payoutId,
          doneAt: new Date(),
        });
        await tx.insert(payouts).values({
          ...bankTieOutWorld.scope,
          id: payoutId,
          payeeKind: 'employee',
          employeeId,
          paymentRequestId: null,
          direction: 'pay',
          method: 'bank_transfer',
          fromBankAccountId: bankTieOutWorld.bankAccountId,
          fromCashAccountId: null,
          payeeBankLast4: '4321',
          currency: 'NPR',
          amount: '1500.00',
          paidOn,
          bankReference: 'T9-F16',
          status: 'recorded',
          recordedBy: bankTieOutWorld.user.id,
        });
        await tx.insert(payoutLines).values({
          ...bankTieOutWorld.scope,
          payoutId,
          lineNo: 1,
          sourceKind: 'people_handoff',
          handoffId,
          amount: '1500.00',
        });
        const [payout] = await tx
          .update(payouts)
          .set({
            number: 'PV-F16-T9',
            seq: 1,
            fiscalYear: '2083/84',
            status: 'confirmed',
            confirmedBy: bankTieOutWorld.verifierUserId,
            confirmedAt: new Date(),
            fxRate: '1',
            amountNpr: '1500.00',
          })
          .where(scoped(bankTieOutWorld.scope).where(payouts, eq(payouts.id, payoutId)))
          .returning();
        const result = await bankTieOutHarness.ledger.recordPosting(
          tx,
          bankTieOutWorld.scope,
          bankTieOutWorld.user,
          employeePostingEvent(payout!, [
            { amount: '1500.00', kind: 'expense_reimbursement', sourceNumber: 'EC-F16-T9' },
          ]),
        );
        return result.event.id;
      },
    );

    const posted = await bankTieOutHarness.postAll(bankTieOutWorld);
    expect(posted[eventId]).toBe('posted');

    const tieOut = (await bankTieOutHarness.tieOuts(bankTieOutWorld, paidOn)).find(
      (row) => row.key === 'T9',
    );
    expect(tieOut?.left).toBe('-1500.00');
    expect(tieOut?.right).toBe('-1500.00');
    expect(tieOut?.difference).toBe('0.00');
  });
});
