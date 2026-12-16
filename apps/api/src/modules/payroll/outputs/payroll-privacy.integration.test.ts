// Integration tests of salary privacy for finance users and in the audit trail (P7 unit F32).
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll/outputs/payroll-privacy.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { AuditEventDto, Permission, Scope } from '@bos/contracts';
import {
  documents,
  payoutLines,
  payoutProofs,
  payouts,
  payrollRuns,
  payslips,
  postingEvents,
  scoped,
} from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Principal } from '../../../platform/authz/principal';
import { visibleAuditEvents } from '../../../platform/audit/audit-visibility';
import { isSalaryPostingEvent } from '../../../platform/audit/people-redaction';
import { PEOPLE_AUDIT_RECORD_TYPES } from '@bos/contracts';
import {
  createPayrollOutputsFixture,
  type PayrollOutputsFixture,
  type RunFixture,
} from './payroll-outputs.fixture';

let f: PayrollOutputsFixture;
let run: RunFixture;
let salaryPayoutIds: string[] = [];
let salaryPayoutLineIds: string[] = [];
let payslipIds: string[] = [];
let proofDocumentId = '';
let exportDocumentId = '';
let e2PayoutId = '';
const proofBytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(1015, 0x20)]);

const statusOf = (error: unknown) => {
  if (typeof error === 'object' && error !== null && 'getStatus' in error) {
    return (error as { getStatus: () => number }).getStatus();
  }
  if (typeof error === 'object' && error !== null && 'status' in error) {
    return (error as { status: number }).status;
  }
  return 0;
};
const codeOf = (error: unknown) => {
  if (typeof error === 'object' && error !== null && 'getResponse' in error) {
    const response = (error as { getResponse: () => unknown }).getResponse();
    if (typeof response === 'object' && response !== null) {
      return (response as { code?: string }).code;
    }
  }
  if (typeof error === 'object' && error !== null && 'response' in error) {
    const response = (error as { response?: unknown }).response;
    if (typeof response === 'object' && response !== null) {
      return (response as { code?: string }).code;
    }
  }
  return undefined;
};
async function rejectOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const sidesOf = (event: AuditEventDto): Record<string, unknown>[] =>
  [event.before, event.after].filter(isObject);

function isSalaryEvent(type: string, event: AuditEventDto): boolean {
  const sides = sidesOf(event);
  if (type === 'payouts') {
    return sides.some(
      (side) =>
        side['payee_kind'] === 'employee' &&
        side['payroll_run_id'] !== undefined &&
        side['payroll_run_id'] !== null,
    );
  }
  if (type === 'payout_lines') {
    return sides.some((side) => side['payslip_id'] !== undefined && side['payslip_id'] !== null);
  }
  if (type === 'posting_events') {
    return sides.some((side) => isSalaryPostingEvent(side));
  }
  return true;
}

async function exportCsvAs(
  principal: Principal,
  userKey: 'founder1' | 'accountant1' = 'accountant1',
) {
  let csv = '';
  await f.withTxAs(userKey, (tx) =>
    f.audit.exportCsv(tx, f.scope, {}, principal, (chunk) => {
      csv += chunk;
    }),
  );
  return csv;
}

const auditOnlyPrincipal = (): Principal => ({
  ...f.users.accountant1.principal,
  grants: new Map<Permission, Scope>([['audit.read', 'all']]),
});

const visibleOf = (
  found: { event: AuditEventDto; approvalTypes: ReadonlyMap<string, string> } | null,
  principal: Principal,
) => (found === null ? [] : visibleAuditEvents(principal, [found.event], found.approvalTypes));

beforeAll(async () => {
  f = await createPayrollOutputsFixture();
  run = await f.createLockedRun({ withRecovery: true });
  await f.harness.postAll(f.world);
  const runRow = (
    await f.read((tx) => tx.select().from(payrollRuns).where(eq(payrollRuns.id, run.runId)))
  )[0]!;
  const batch = await f.asUser('prep1', () =>
    f.outputs.createPayoutBatch(
      run.runId,
      { expectedVersion: runRow.version, fromBankAccountId: f.banks.pay, paidOn: run.endDate },
      randomUUID(),
    ),
  );
  const created = await f.asUser('prep1', () =>
    f.outputs.createProofFile(run.runId, {
      filename: 'bank-confirmation.pdf',
      declaredMime: 'application/pdf',
      sizeBytes: proofBytes.length,
    }),
  );
  proofDocumentId = created.documentId;
  const version = await f.asUser('prep1', () =>
    f.outputs.receiveProofFile(
      run.runId,
      created.documentId,
      created.versionId,
      Readable.from(proofBytes),
      proofBytes.length,
    ),
  );
  await f.markVersionClean(created.documentId, version.id);
  await f.asUser('prep1', () =>
    f.outputs.linkProof(run.runId, { documentId: created.documentId }, randomUUID()),
  );
  const exported = await f.asUser('founder1', () =>
    f.batches.export(batch.id, { expectedVersion: batch.version }, randomUUID()),
  );
  exportDocumentId = exported.exportDocumentId!;
  await f.asUser('conf1', () =>
    f.batches.confirm(
      batch.id,
      {
        expectedVersion: exported.version,
        results: batch.payouts.map((payout, index) => ({
          payoutId: payout.id,
          outcome: 'paid' as const,
          bankReference: `PRIV-${String(index + 1).padStart(3, '0')}`,
        })),
      },
      randomUUID(),
    ),
  );
  await f.harness.postAll(f.world);
  const payoutRows = await f.read((tx) =>
    tx
      .select()
      .from(payouts)
      .where(scoped(f.scope).where(payouts, eq(payouts.payrollRunId, run.runId))),
  );
  salaryPayoutIds = payoutRows.map((row) => row.id);
  e2PayoutId = payoutRows.find((row) => row.employeeId === f.employees.E2)!.id;
  const lineRows = await f.read((tx) =>
    tx
      .select()
      .from(payoutLines)
      .where(scoped(f.scope).where(payoutLines, inArray(payoutLines.payoutId, salaryPayoutIds))),
  );
  salaryPayoutLineIds = lineRows.map((row) => row.id);
  const slips = await f.read((tx) =>
    tx
      .select()
      .from(payslips)
      .where(scoped(f.scope).where(payslips, eq(payslips.runId, run.runId))),
  );
  payslipIds = slips.map((row) => row.id);
}, 240_000);

afterAll(async () => {
  await f?.close();
});

describe('salary privacy for finance users', () => {
  it('S1 an accountant cannot read one salary from payouts', async () => {
    const list = await f.asUser('accountant1', () => f.payouts.list({ limit: 100, offset: 0 }));
    expect(list.rows.some((row) => salaryPayoutIds.includes(row.id))).toBe(false);
    for (const payoutId of salaryPayoutIds) {
      const getError = await rejectOf(f.asUser('accountant1', () => f.payouts.get(payoutId)));
      expect(statusOf(getError)).toBe(404);
    }
    const payoutId = salaryPayoutIds[0]!;
    const confirmError = await rejectOf(
      f.asUser('accountant1', () =>
        f.payouts.confirmCommand(payoutId, { expectedVersion: 1 }, randomUUID()),
      ),
    );
    expect(statusOf(confirmError)).toBe(404);
    const reverseError = await rejectOf(
      f.asUser('accountant1', () =>
        f.payouts.reverseCommand(payoutId, { expectedVersion: 1, reason: 'Test' }, randomUUID()),
      ),
    );
    expect(statusOf(reverseError)).toBe(404);
  });

  it('S2 an accountant cannot read one salary from the batch, the bank file or the proof', async () => {
    const batchId = (
      await f.read((tx) =>
        tx
          .select({ batchId: payouts.batchId })
          .from(payouts)
          .where(eq(payouts.id, salaryPayoutIds[0]!)),
      )
    )[0]!.batchId!;
    const list = await f.asUser('accountant1', () => f.batches.list({ limit: 25, offset: 0 }));
    const row = list.rows.find((item) => item.id === batchId);
    expect(row).toMatchObject({
      totalAmount: '75000.00',
      payoutCount: 2,
      exportDocumentId: null,
    });
    const getError = await rejectOf(f.asUser('accountant1', () => f.batches.get(batchId)));
    expect(statusOf(getError)).toBe(403);
    expect(codeOf(getError)).toBe('forbidden');
    const bankFileError = await rejectOf(
      f.asUser('accountant1', () => f.documents.get(f.scope, exportDocumentId)),
    );
    expect(statusOf(bankFileError)).toBe(404);
    const proofError = await rejectOf(
      f.asUser('accountant1', () => f.documents.get(f.scope, proofDocumentId)),
    );
    expect(statusOf(proofError)).toBe(404);
    const outputsError = await rejectOf(
      f.asUser('accountant1', () => f.outputs.outputs(run.runId)),
    );
    expect(statusOf(outputsError)).toBe(403);
    expect(codeOf(outputsError)).toBe('forbidden');
    const proofCreateError = await rejectOf(
      f.asUser('accountant1', () =>
        f.outputs.createProofFile(run.runId, {
          filename: 'proof.pdf',
          declaredMime: 'application/pdf',
          sizeBytes: 1024,
        }),
      ),
    );
    expect(statusOf(proofCreateError)).toBe(403);
    expect(codeOf(proofCreateError)).toBe('forbidden');
  });

  it('S3 an accountant cannot read the payroll account statement', async () => {
    const profile = {
      columnMap: { txnDate: 0, description: 1, debit: 2, credit: 3 },
      dateFormat: 'DD/MM/YYYY' as const,
      amountStyle: 'two_columns' as const,
      headerRows: 1,
    };
    const csv = [
      'Date,Description,Money out,Money in',
      '01/01/2027,SALARY ONE,45000.00,0.00',
      '01/01/2027,SALARY TWO,30000.00,0.00',
    ].join('\n');
    await f.asUser('founder1', () =>
      f.bankStatements.saveProfile(f.banks.pay, profile, randomUUID()),
    );
    const previewed = await f.asUser('founder1', () =>
      f.bankStatements.preview(f.banks.pay, 'salary.csv', csv),
    );
    await f.markVersionClean(previewed.documentId);
    const imported = await f.asUser('founder1', () =>
      f.bankStatements.import(previewed.id, { expectedVersion: 1 }, randomUUID()),
    );
    expect(imported.status).toBe('imported');
    expect(imported.lines).toHaveLength(2);

    const list = await f.asUser('accountant1', () =>
      f.bankStatements.list({ limit: 25, offset: 0 }),
    );
    expect(list.rows.some((row) => row.id === previewed.id)).toBe(false);
    const previewError = await rejectOf(
      f.asUser('accountant1', () => f.bankStatements.preview(f.banks.pay, 'salary.csv', csv)),
    );
    expect(statusOf(previewError)).toBe(404);
    const detailError = await rejectOf(
      f.asUser('accountant1', () => f.bankStatements.get(previewed.id)),
    );
    expect(statusOf(detailError)).toBe(404);
    const fileError = await rejectOf(
      f.asUser('accountant1', () => f.documents.get(f.scope, previewed.documentId)),
    );
    expect(statusOf(fileError)).toBe(404);
  });

  it('S4 an accountant cannot read the payroll account reconciliation', async () => {
    const started = await f.asUser('founder1', () =>
      f.bankReconciliations.start(
        { bankAccountId: f.banks.pay, asOfDate: f.today, statementBalance: '0.00' },
        randomUUID(),
      ),
    );
    const list = await f.asUser('accountant1', () =>
      f.bankReconciliations.list({ limit: 25, offset: 0 }),
    );
    expect(list.rows.some((row) => row.id === started.id)).toBe(false);
    const getError = await rejectOf(
      f.asUser('accountant1', () => f.bankReconciliations.get(started.id)),
    );
    expect(statusOf(getError)).toBe(404);
  });

  it('V1 audit list hides salary rows from an audit-only reader', async () => {
    const accountant = f.users.accountant1.principal;
    const raw: AuditEventDto[] = [];
    for (const type of ['payouts', 'payout_lines', 'payslips', 'payroll_runs']) {
      raw.push(...(await f.audit.list(f.scope, { entityType: type, limit: 200 })));
    }
    const blocked = new Set([...salaryPayoutIds, ...salaryPayoutLineIds, ...payslipIds, run.runId]);
    const visible = visibleAuditEvents(accountant, raw);
    expect(visible.some((event) => blocked.has(event.entityId))).toBe(false);
    expect(
      visible.some(
        (event) => event.entityType === 'payouts' && event.entityId === f.vendorPayout.payoutId,
      ),
    ).toBe(true);
  });

  it('V2 audit detail and record history hide them too', async () => {
    const accountant = f.users.accountant1.principal;
    const blocked = new Set([...salaryPayoutIds, ...salaryPayoutLineIds, ...payslipIds, run.runId]);
    const raw: AuditEventDto[] = [];
    for (const type of ['payouts', 'payout_lines', 'payslips', 'payroll_runs']) {
      raw.push(...(await f.audit.list(f.scope, { entityType: type, limit: 200 })));
    }
    for (const event of raw.filter((item) => blocked.has(item.entityId))) {
      const found = await f.audit.getEvent(f.scope, event.id);
      expect(visibleOf(found, accountant)).toEqual([]);
    }
    const [payoutId] = salaryPayoutIds;
    const history = await f.audit.list(f.scope, {
      entityType: 'payouts',
      entityId: payoutId!,
      order: 'desc',
      limit: 50,
    });
    expect(visibleAuditEvents(accountant, history)).toEqual([]);
  });

  it('V3 audit export hides them too', async () => {
    const accountant = f.users.accountant1.principal;
    const csv = await exportCsvAs(accountant);
    for (const id of [...salaryPayoutIds, ...salaryPayoutLineIds, ...payslipIds, run.runId]) {
      expect(csv).not.toContain(`"${id}"`);
    }
  });

  it('V4 salary posting events are hidden from list, detail, history and export', async () => {
    const [e2Payout] = await f.read((tx) =>
      tx.select().from(payouts).where(eq(payouts.id, e2PayoutId)),
    );
    await f.asUser('conf1', () =>
      f.payouts.reverseCommand(
        e2PayoutId,
        { expectedVersion: e2Payout!.version, reason: 'Bounced' },
        randomUUID(),
      ),
    );
    const control = await f.withTxAs('founder1', (tx) =>
      f.ledger.recordPosting(
        tx,
        f.scope,
        { kind: 'user', id: f.users.founder1.id, correlationId: randomUUID() },
        {
          eventType: 'finance.bank_entry.confirmed',
          sourceType: 'bank_entry',
          sourceId: randomUUID(),
          accountingDate: f.today,
          documentDate: f.today,
          currency: 'NPR',
          fxRate: '1',
          fxSource: null,
          fxDate: null,
          components: [
            {
              key: 'bank_charge',
              amount: '50.00',
              amountNpr: '50.00',
              link: { ownerType: 'company_bank_account', ownerId: f.banks.pay },
              memo: 'Bank charge',
            },
          ],
        },
      ),
    );
    const controlEventId = String(control.event.id);
    const salaryPostingRows = await f.read((tx) =>
      tx
        .select()
        .from(postingEvents)
        .where(
          scoped(f.scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'employee_payout'),
              inArray(postingEvents.sourceId, salaryPayoutIds),
            ),
          ),
        ),
    );
    const salaryEventIds = salaryPostingRows.map((row) => String(row.id));
    expect(
      salaryPostingRows.filter((row) => row.event === 'finance.employee_payout.confirmed'),
    ).toHaveLength(2);
    expect(
      salaryPostingRows.filter((row) => row.event === 'finance.employee_payout.reversed'),
    ).toHaveLength(1);
    const accountant = f.users.accountant1.principal;
    const founder = f.users.founder1.principal;

    const raw = await f.audit.list(f.scope, { entityType: 'posting_events', limit: 200 });
    const visibleAccountant = visibleAuditEvents(accountant, raw);
    expect(visibleAccountant.some((event) => salaryEventIds.includes(event.entityId))).toBe(false);
    expect(visibleAccountant.some((event) => event.entityId === controlEventId)).toBe(true);
    const visibleFounder = visibleAuditEvents(founder, raw);
    expect(
      salaryEventIds.every((id) => visibleFounder.some((event) => event.entityId === id)),
    ).toBe(true);

    for (const eventId of salaryEventIds) {
      const auditEvent = raw.find((event) => event.entityId === eventId);
      expect(auditEvent).toBeDefined();
      const found = await f.audit.getEvent(f.scope, auditEvent!.id);
      expect(visibleOf(found, accountant)).toEqual([]);
      expect(visibleOf(found, founder)).not.toEqual([]);
      const history = await f.audit.list(f.scope, {
        entityType: 'posting_events',
        entityId: eventId,
        order: 'desc',
        limit: 50,
      });
      expect(visibleAuditEvents(accountant, history)).toEqual([]);
      expect(visibleAuditEvents(founder, history).length).toBeGreaterThan(0);
    }
    const controlAuditEvent = raw.find((event) => event.entityId === controlEventId);
    expect(controlAuditEvent).toBeDefined();
    const controlFound = await f.audit.getEvent(f.scope, controlAuditEvent!.id);
    expect(visibleOf(controlFound, accountant)).not.toEqual([]);
    const controlHistory = await f.audit.list(f.scope, {
      entityType: 'posting_events',
      entityId: controlEventId,
      order: 'desc',
      limit: 50,
    });
    expect(visibleAuditEvents(accountant, controlHistory)).not.toEqual([]);

    const accountantCsv = await exportCsvAs(accountant);
    for (const id of salaryEventIds) expect(accountantCsv).not.toContain(`"${id}"`);
    expect(accountantCsv).toContain(`"${controlEventId}"`);
    const founderCsv = await exportCsvAs(founder, 'founder1');
    for (const id of salaryEventIds) expect(founderCsv).toContain(`"${id}"`);
  });

  it('A2 every payroll record type is withheld from audit-only credentials', async () => {
    const auditOnly = auditOnlyPrincipal();
    const required = [
      'payroll_runs',
      'payslips',
      'payslip_lines',
      'employee_salaries',
      'payroll_components',
      'payouts',
    ];
    const typesWithRows = new Set<string>();
    const blockedEntityIds = new Set<string>();
    const salaryTypes = new Set(['payouts', 'payout_lines', 'posting_events']);
    let rawByType: { type: string; raw: AuditEventDto[] }[] = [];
    for (const type of PEOPLE_AUDIT_RECORD_TYPES) {
      const raw = await f.audit.list(f.scope, { entityType: type, limit: 200 });
      if (raw.length === 0) continue;
      rawByType.push({ type, raw });
      const relevant = salaryTypes.has(type)
        ? raw.filter((event) => isSalaryEvent(type, event))
        : raw;
      if (relevant.length > 0) typesWithRows.add(type);
      for (const event of relevant) blockedEntityIds.add(event.entityId);
    }
    for (const type of required) expect(typesWithRows.has(type), type).toBe(true);

    const exportCsv = await exportCsvAs(auditOnly);
    for (const { type, raw } of rawByType) {
      const restricted = salaryTypes.has(type)
        ? raw.filter((event) => isSalaryEvent(type, event))
        : raw;
      if (restricted.length === 0) continue;
      const restrictedIds = new Set(restricted.map((event) => event.entityId));
      const visible = visibleAuditEvents(auditOnly, raw);
      expect(
        visible.filter((event) => restrictedIds.has(event.entityId)),
        `${type} list`,
      ).toEqual([]);
      for (const event of restricted) {
        const found = await f.audit.getEvent(f.scope, event.id);
        expect(visibleOf(found, auditOnly), `${type} detail ${event.id}`).toEqual([]);
      }
      const entityIds = [...restrictedIds].slice(0, 20);
      for (const entityId of entityIds) {
        const history = await f.audit.list(f.scope, {
          entityType: type,
          entityId,
          order: 'desc',
          limit: 50,
        });
        expect(visibleAuditEvents(auditOnly, history), `${type} history ${entityId}`).toEqual([]);
      }
    }
    for (const id of blockedEntityIds) expect(exportCsv).not.toContain(`"${id}"`);
    rawByType = [];
  });

  it('Y1 bos_system cannot read a salary row', async () => {
    const pool = new Pool({ connectionString: f.harness.testDb.systemUrl, max: 1 });
    try {
      for (const table of [
        'payslips',
        'payslip_lines',
        'employee_salaries',
        'payouts',
        'payout_lines',
      ]) {
        const error = await rejectOf(pool.query(`SELECT 1 FROM app.${table} LIMIT 1`));
        expect((error as { code?: string }).code, table).toBe('42501');
      }
    } finally {
      await pool.end();
    }
  });
});
