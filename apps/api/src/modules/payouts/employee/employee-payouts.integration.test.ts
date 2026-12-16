import 'reflect-metadata';

import { randomBytes, randomUUID } from 'node:crypto';

import type { RecordEmployeePayoutBody, RoleKey } from '@bos/contracts';
import {
  createCompanyBankAccount,
  documentVersions,
  documents,
  expensePaymentHandoffs,
  payoutLines,
  payoutProofs,
  postingEvents,
  payouts,
} from '@bos/db';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { and, count, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import { FieldKeyring } from '../../../platform/config/config';
import { FieldCipher } from '../../../platform/crypto/field-cipher';
import type { Db } from '../../../platform/db/db.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { buildServices, fakeCaller, HR_GRANTS } from '../../employees/structure/test/harness';
import {
  claimHandoffs,
  httpErrorOf,
  setUp,
  type ExpenseApprovalHarness,
} from '../../expenses/test/approval-harness';
import { ExpensePayoutPort } from '../../expenses/handoffs/expense-payout.port';
import { LedgerService } from '../../ledger/ledger.service';
import { PayoutReadService } from '../payout-read.service';
import { PayoutsService } from '../payouts.service';
import { EmployeePayeeHandler } from './employee-payee.handler';
import { EmployeePayoutsCaller } from './employee-payouts.caller';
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

function employeePayoutServicesAs(userId: string, role: RoleKey) {
  const principal = h.principalFor(userId, role);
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
    authz as AuthzService,
    h.audit,
  );
  const payoutRead = new PayoutReadService(db);
  const notify = h.notify as unknown as NotifyService;
  const payoutsService = new PayoutsService(
    db,
    h.audit,
    authz as AuthzService,
    caller as never,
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
      caller as unknown as EmployeePayoutsCaller,
      h.audit,
      documentsService,
      notify,
      h.payout as ExpensePayoutPort,
      employeeBankAccounts,
      payoutsService,
      payoutRead,
    ),
    payouts: payoutsService,
  };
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
    const recorder = employeePayoutServicesAs(h.U.accountant, 'accountant');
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
