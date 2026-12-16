import type {
  CreatePayrollPayoutBatchBody,
  DocumentVersionDto,
  LinkSalaryProofBody,
  PayrollReportDto,
  PayrollReportQuery,
  PayrollRunOutputsDto,
  PayoutBatchDetailDto,
  Permission,
  SalaryProofFileBody,
} from '@bos/contracts';
import { PayrollReportKeySchema } from '@bos/contracts';
import {
  companyBankAccounts,
  documentVersions,
  documents,
  fiscalPeriods,
  payrollComponentVersions,
  payrollComponents,
  payrollRuns,
  payoutBatches,
  payoutLines,
  payoutProofs,
  payouts,
  payslipLines,
  payslips,
  scoped,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { and, asc, count, eq, inArray, isNotNull, ne } from 'drizzle-orm';
import type { Readable } from 'node:stream';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EmployeeBankAccountsService } from '../../employees/employee-bank-accounts.service';
import { EmployeesService } from '../../employees/employees.service';
import { PayoutBatchesService } from '../../payouts/batches/payout-batches.service';
import { PayoutError } from '../../payouts/payout.errors';
import { LIVE_PAYOUT_STATUSES } from '../../payouts/payout.rules';
import { PAYOUT_AUDIT_ENTITY, PayoutsService } from '../../payouts/payouts.service';
import { PayrollError } from '../config/payroll-components.service';
import { PayrollOutputsCaller } from './payroll-outputs.caller';
import { buildPayrollReport, type PayrollReportSlip } from './payroll-reports';
import { PAYROLL_OUTPUTS_CLOCK, SALARY_PROOF_OWNER_TYPE } from './salary-payout.rules';

const forbiddenSalary = () =>
  new ForbiddenException({
    code: 'forbidden',
    message: 'Your roles do not include salary payments',
  });
const forbiddenReports = () =>
  new ForbiddenException({
    code: 'forbidden',
    message: 'Your roles do not include payroll reports',
  });
const notFoundRun = () =>
  new NotFoundException({ code: 'not_found', message: 'Payroll run not found' });
const notFoundDocument = () =>
  new NotFoundException({ code: 'not_found', message: 'Document not found' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const staleVersion = () =>
  conflict('conflict', 'This payment was changed by someone else; reload it and try again');

@Injectable()
export class PayrollOutputsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollOutputsCaller,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly payouts: PayoutsService,
    private readonly batches: PayoutBatchesService,
    private readonly employees: EmployeesService,
    private readonly bankAccounts: EmployeeBankAccountsService,
    @Optional()
    @Inject(PAYROLL_OUTPUTS_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  private require(principal: Principal | undefined, ...keys: Permission[]): void {
    if (principal === undefined) throw forbiddenSalary();
    for (const key of keys) {
      if (!can(principal, key).allowed) throw forbiddenSalary();
    }
  }

  private userOf(actor: Actor): string {
    if (actor.kind !== 'user') {
      throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
    }
    return actor.id;
  }

  private async findRun(tx: DbTransaction, scope: TxScope, id: string) {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)));
    if (run === undefined) throw notFoundRun();
    return run;
  }

  private async lockRun(tx: DbTransaction, scope: TxScope, id: string) {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)))
      .for('update');
    if (run === undefined) throw notFoundRun();
    return run;
  }

  private async livePayslipIds(
    tx: DbTransaction,
    scope: TxScope,
    payslipIds: readonly string[],
  ): Promise<Set<string>> {
    if (payslipIds.length === 0) return new Set();
    const rows = await tx
      .selectDistinct({ payslipId: payoutLines.payslipId })
      .from(payoutLines)
      .innerJoin(
        payouts,
        and(
          eq(payouts.tenantId, payoutLines.tenantId),
          eq(payouts.organizationId, payoutLines.organizationId),
          eq(payouts.id, payoutLines.payoutId),
        ),
      )
      .where(
        and(
          scoped(scope).where(payoutLines, inArray(payoutLines.payslipId, [...payslipIds])),
          inArray(payouts.status, [...LIVE_PAYOUT_STATUSES]),
        ),
      );
    return new Set(rows.map((row) => row.payslipId).filter((id): id is string => id !== null));
  }

  private async outputsOf(
    tx: DbTransaction,
    scope: TxScope,
    run: typeof payrollRuns.$inferSelect,
  ): Promise<PayrollRunOutputsDto> {
    const [period] = await tx
      .select({ name: fiscalPeriods.name })
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, run.fiscalPeriodId)));
    const slipRows = await tx
      .select()
      .from(payslips)
      .where(scoped(scope).where(payslips, eq(payslips.runId, run.id)));
    const slipIds = slipRows.map((slip) => slip.id);
    const live = await this.livePayslipIds(tx, scope, slipIds);
    const payable = slipRows.filter(
      (slip) =>
        ['final', 'published', 'unpublished'].includes(slip.status) &&
        new Dec(slip.net).gt(0) &&
        !live.has(slip.id),
    );
    const payableNet = payable.reduce((sum, slip) => sum.plus(slip.net), new Dec(0)).toFixed(2);
    const recordedRows = await tx
      .select({ id: payouts.id })
      .from(payouts)
      .where(
        scoped(scope).where(
          payouts,
          and(eq(payouts.payrollRunId, run.id), eq(payouts.status, 'recorded')),
        ),
      );
    const proofRows =
      recordedRows.length === 0
        ? []
        : await tx
            .select({ payoutId: payoutProofs.payoutId })
            .from(payoutProofs)
            .where(
              scoped(scope).where(
                payoutProofs,
                inArray(
                  payoutProofs.payoutId,
                  recordedRows.map((row) => row.id),
                ),
              ),
            );
    const proofSet = new Set(proofRows.map((row) => row.payoutId));
    const batchRows = await tx
      .select()
      .from(payoutBatches)
      .where(
        scoped(scope).where(
          payoutBatches,
          inArray(
            payoutBatches.id,
            tx
              .select({ batchId: payouts.batchId })
              .from(payouts)
              .where(
                scoped(scope).where(
                  payouts,
                  and(eq(payouts.payrollRunId, run.id), isNotNull(payouts.batchId)),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(payoutBatches.createdAt));
    const batchIds = batchRows.map((batch) => batch.id);
    const batchPayoutRows =
      batchIds.length === 0
        ? []
        : await tx
            .select({ batchId: payouts.batchId, status: payouts.status })
            .from(payouts)
            .where(
              scoped(scope).where(
                payouts,
                and(inArray(payouts.batchId, batchIds), ne(payouts.status, 'rejected')),
              ),
            );
    const countByBatch = new Map<string, number>();
    for (const row of batchPayoutRows) {
      if (row.batchId === null) continue;
      countByBatch.set(row.batchId, (countByBatch.get(row.batchId) ?? 0) + 1);
    }
    return {
      runId: run.id,
      runVersion: run.runVersion,
      version: run.version,
      periodName: period?.name ?? '',
      fiscalPeriodId: run.fiscalPeriodId,
      status: run.status,
      isTrial: run.isTrial,
      payslipCount: slipRows.length,
      payableCount: payable.length,
      payableNet,
      recordedCount: recordedRows.length,
      paidCount: slipRows.filter((slip) => slip.paidPayoutId !== null).length,
      withoutProofCount: recordedRows.filter((row) => !proofSet.has(row.id)).length,
      batches: batchRows.map((batch) => ({
        id: batch.id,
        number: batch.number,
        status: batch.status as PayrollRunOutputsDto['batches'][number]['status'],
        totalAmount: batch.totalAmount,
        payoutCount: countByBatch.get(batch.id) ?? 0,
      })),
    };
  }

  async outputs(runId: string): Promise<PayrollRunOutputsDto> {
    const { scope, actor, principal } = this.caller.current();
    if (
      principal === undefined ||
      (!can(principal, 'payroll.report.read').allowed &&
        !can(principal, 'payroll.payout.read').allowed)
    ) {
      throw forbiddenReports();
    }
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const run = await this.findRun(tx, scope, runId);
        return await this.outputsOf(tx, scope, run);
      },
      READ_ONLY,
    );
  }

  async createPayoutBatch(
    runId: string,
    body: CreatePayrollPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    this.require(principal, 'payroll.payout.read', 'payables.payout.record');
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'payroll.payout_batch.create',
          key: idempotencyKey,
          body: { runId, ...body },
        },
        async () => {
          const run = await this.lockRun(tx, scope, runId);
          if (run.status !== 'locked') {
            throw new PayrollError('payroll_run_not_locked', 'The payroll run is not locked yet');
          }
          if (run.isTrial) throw new PayrollError('payroll_run_trial', 'This is a trial run');
          if (run.version !== body.expectedVersion) throw staleVersion();
          const [account] = await tx
            .select({
              status: companyBankAccounts.status,
              currency: companyBankAccounts.currency,
              isPayrollAccount: companyBankAccounts.isPayrollAccount,
            })
            .from(companyBankAccounts)
            .where(
              scoped(scope).where(
                companyBankAccounts,
                eq(companyBankAccounts.id, body.fromBankAccountId),
              ),
            )
            .for('share');
          if (
            account === undefined ||
            account.status === 'retired' ||
            account.isPayrollAccount !== true
          ) {
            throw new UnprocessableEntityException({
              code: 'BANK_ACCOUNT_INVALID',
              message:
                'Salaries can be paid only from an active bank account marked as a payroll account',
            });
          }
          if (account.currency !== 'NPR') {
            throw new PayoutError(
              'PAYOUT_ACCOUNT_CURRENCY',
              `The paying account holds ${account.currency}, salaries are paid in NPR`,
            );
          }
          const allSlips = await tx
            .select()
            .from(payslips)
            .where(
              scoped(scope).where(
                payslips,
                and(
                  eq(payslips.runId, run.id),
                  inArray(payslips.status, ['final', 'published', 'unpublished']),
                ),
              ),
            )
            .orderBy(asc(payslips.id))
            .for('update');
          const candidates = allSlips.filter((slip) => new Dec(slip.net).gt(0));
          const live = await this.livePayslipIds(
            tx,
            scope,
            candidates.map((slip) => slip.id),
          );
          const slips = candidates.filter((slip) => !live.has(slip.id));
          if (slips.length === 0) {
            throw new ConflictException({
              code: 'payroll_payouts_exist',
              message: 'Payments for this run already exist',
            });
          }
          const employeeIds = [...new Set(slips.map((slip) => slip.employeeId))].sort();
          const last4ByEmployee = new Map<string, string | null>();
          const missing: string[] = [];
          for (const employeeId of employeeIds) {
            const employeeAccount = await this.bankAccounts.primaryAccountFor(
              tx,
              scope,
              employeeId,
            );
            const last4 = employeeAccount?.last4 ?? null;
            last4ByEmployee.set(employeeId, last4);
            if (last4 === null) missing.push(employeeId);
          }
          if (missing.length > 0) {
            throw new ConflictException({
              code: 'EMPLOYEE_BANK_ACCOUNT_MISSING',
              message: 'Some employees have no bank account',
              details: { employeeIds: missing.join(',') },
            });
          }
          const recorder = this.userOf(actor);
          const payoutIds: string[] = [];
          for (const slip of slips) {
            const [payout] = await tx
              .insert(payouts)
              .values({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                payeeKind: 'employee',
                employeeId: slip.employeeId,
                direction: 'pay',
                vendorId: null,
                paymentRequestId: null,
                payrollRunId: run.id,
                method: 'bank_transfer',
                fromBankAccountId: body.fromBankAccountId,
                payeeBankLast4: last4ByEmployee.get(slip.employeeId)!,
                currency: 'NPR',
                amount: slip.net,
                paidOn: body.paidOn,
                bankReference: null,
                status: 'recorded',
                recordedBy: recorder,
                fxRate: null,
                fxSource: null,
                fxDate: null,
              })
              .returning();
            if (payout === undefined) throw new Error('salary payout insert returned no row');
            await tx.insert(payoutLines).values({
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              payoutId: payout.id,
              lineNo: 1,
              sourceKind: 'payslip',
              payslipId: slip.id,
              amount: slip.net,
            });
            await this.audit.record(tx, {
              action: 'payables.payout.recorded',
              entityType: PAYOUT_AUDIT_ENTITY,
              entityId: payout.id,
              after: {
                status: 'recorded',
                amount: slip.net,
                currency: 'NPR',
                payee_kind: 'employee',
                payroll_run_id: run.id,
              },
            });
            payoutIds.push(payout.id);
          }
          const batch = await this.batches.createBatch(tx, scope, actor, {
            fromBankAccountId: body.fromBankAccountId,
            payoutIds,
            containsSalary: true,
          });
          await this.audit.record(tx, {
            action: 'payroll.payout_batch.created',
            entityType: 'payroll_runs',
            entityId: run.id,
            after: { batchId: batch.id, batchNumber: batch.number, payoutCount: payoutIds.length },
          });
          return {
            status: 201,
            response: await this.batches.detailInTx(tx, scope, principal, batch.id),
          };
        },
      );
      return done.response;
    });
  }

  async createProofFile(
    runId: string,
    body: SalaryProofFileBody,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    const { scope, actor, principal } = this.caller.current();
    this.require(principal, 'payroll.payout.read', 'payables.payout.record');
    return withTx(this.db, scope, actor, async (tx) => {
      const run = await this.findRun(tx, scope, runId);
      const [row] = await tx
        .select({ n: count() })
        .from(payouts)
        .where(
          scoped(scope).where(
            payouts,
            and(eq(payouts.payrollRunId, run.id), eq(payouts.status, 'recorded')),
          ),
        );
      if (Number(row?.n ?? 0) === 0) {
        throw conflict('invalid_transition', 'This run has no payment waiting for proof');
      }
      const created = await this.documents.create(tx, {
        ownerType: SALARY_PROOF_OWNER_TYPE,
        ownerId: runId,
        filename: body.filename,
        declaredMime: body.declaredMime,
        sizeBytes: body.sizeBytes,
      });
      return {
        documentId: created.documentId,
        versionId: created.versionId,
        uploadPath: `/v1/payroll/runs/${runId}/payout-proof-files/${created.documentId}/versions/${created.versionId}/content`,
      };
    });
  }

  async receiveProofFile(
    runId: string,
    documentId: string,
    versionId: string,
    src: Readable,
    contentLength: number,
  ): Promise<DocumentVersionDto> {
    const { scope, actor, principal } = this.caller.current();
    this.require(principal, 'payroll.payout.read');
    const found = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .innerJoin(
            documents,
            and(
              eq(documents.tenantId, documentVersions.tenantId),
              eq(documents.organizationId, documentVersions.organizationId),
              eq(documents.id, documentVersions.documentId),
            ),
          )
          .where(
            and(
              scoped(scope).where(documents, eq(documents.id, documentId)),
              eq(documents.ownerType, SALARY_PROOF_OWNER_TYPE),
              eq(documents.ownerId, runId),
              eq(documentVersions.id, versionId),
            ),
          )
          .limit(1),
      READ_ONLY,
    );
    if (found.length === 0) throw notFoundDocument();
    if (src.readableEnded) {
      throw new UnsupportedMediaTypeException(
        'Send the file with its own Content-Type (for example application/pdf), not as JSON or a form',
      );
    }
    return this.documents.receiveContent(versionId, src, contentLength, {
      documentId,
      who: { scope, actor },
    });
  }

  async linkProof(
    runId: string,
    body: LinkSalaryProofBody,
    idempotencyKey: string,
  ): Promise<PayrollRunOutputsDto> {
    const { scope, actor, principal } = this.caller.current();
    this.require(principal, 'payroll.payout.read', 'payables.payout.record');
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'payroll.payout_proof.link',
          key: idempotencyKey,
          body: { runId, ...body },
        },
        async () => {
          const [run] = await tx
            .select()
            .from(payrollRuns)
            .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, runId)))
            .for('share');
          if (run === undefined) throw notFoundRun();
          const rows = await tx
            .select()
            .from(payouts)
            .where(
              scoped(scope).where(
                payouts,
                and(eq(payouts.payrollRunId, runId), eq(payouts.status, 'recorded')),
              ),
            )
            .orderBy(asc(payouts.id))
            .for('update');
          const countProofs = async () => {
            const [result] = await tx
              .select({ n: count() })
              .from(payoutProofs)
              .where(
                scoped(scope).where(
                  payoutProofs,
                  and(
                    eq(payoutProofs.documentId, body.documentId),
                    inArray(
                      payoutProofs.payoutId,
                      tx
                        .select({ id: payouts.id })
                        .from(payouts)
                        .where(scoped(scope).where(payouts, eq(payouts.payrollRunId, runId))),
                    ),
                  ),
                ),
              );
            return Number(result?.n ?? 0);
          };
          if (rows.length === 0) {
            // A retry after the payments were confirmed still answers 200 when this proof already
            // belongs to the run; otherwise a run with nothing waiting is an invalid transition.
            const linked = await countProofs();
            if (linked === 0) {
              throw conflict('invalid_transition', 'This run has no payment waiting for proof');
            }
            await this.audit.record(tx, {
              action: 'payroll.payout_proof.linked',
              entityType: 'payroll_runs',
              entityId: runId,
              after: { documentId: body.documentId, payoutCount: 0 },
            });
            return { status: 200, response: await this.outputsOf(tx, scope, run) };
          }
          const before = await countProofs();
          for (const row of rows) {
            await this.payouts.linkProofs(tx, scope, actor, row, [body.documentId]);
          }
          const after = await countProofs();
          const linked = Math.max(0, after - before);
          await this.audit.record(tx, {
            action: 'payroll.payout_proof.linked',
            entityType: 'payroll_runs',
            entityId: runId,
            after: { documentId: body.documentId, payoutCount: linked },
          });
          return { status: 200, response: await this.outputsOf(tx, scope, run) };
        },
      );
      return done.response;
    });
  }

  async report(key: string, query: PayrollReportQuery): Promise<PayrollReportDto> {
    const { scope, actor, principal } = this.caller.current();
    if (principal === undefined || !can(principal, 'payroll.report.read').allowed) {
      throw forbiddenReports();
    }
    const parsedKey = PayrollReportKeySchema.safeParse(key);
    if (!parsedKey.success) {
      throw new NotFoundException({
        code: 'payroll_report_unknown',
        message: 'This report does not exist',
      });
    }
    const reportKey = parsedKey.data;
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        let runs: (typeof payrollRuns.$inferSelect)[];
        if (query.runId !== undefined) {
          const [run] = await tx
            .select()
            .from(payrollRuns)
            .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, query.runId)));
          if (run === undefined) throw notFoundRun();
          if (run.status !== 'locked') {
            throw new PayrollError('payroll_run_not_locked', 'The payroll run is not locked yet');
          }
          runs = [run];
        } else {
          runs = await tx
            .select()
            .from(payrollRuns)
            .where(
              scoped(scope).where(
                payrollRuns,
                and(
                  eq(payrollRuns.fiscalPeriodId, query.fiscalPeriodId!),
                  eq(payrollRuns.status, 'locked'),
                ),
              ),
            )
            .orderBy(asc(payrollRuns.kind), asc(payrollRuns.runVersion));
        }
        const runIds = runs.map((run) => run.id);
        const slips =
          runIds.length === 0
            ? []
            : await tx
                .select()
                .from(payslips)
                .where(scoped(scope).where(payslips, inArray(payslips.runId, runIds)))
                .orderBy(asc(payslips.id));
        const slipIds = slips.map((slip) => slip.id);
        const lines =
          slipIds.length === 0
            ? []
            : await tx
                .select()
                .from(payslipLines)
                .where(scoped(scope).where(payslipLines, inArray(payslipLines.payslipId, slipIds)));
        const componentIds = [...new Set(lines.map((line) => line.componentId))];
        const versionIds = [...new Set(lines.map((line) => line.componentVersionId))];
        const components =
          componentIds.length === 0
            ? []
            : await tx
                .select({
                  id: payrollComponents.id,
                  code: payrollComponents.code,
                  name: payrollComponents.name,
                  kind: payrollComponents.kind,
                  tags: payrollComponents.tags,
                  sort: payrollComponents.sort,
                })
                .from(payrollComponents)
                .where(
                  scoped(scope).where(
                    payrollComponents,
                    inArray(payrollComponents.id, componentIds),
                  ),
                );
        const exampleRows =
          versionIds.length === 0
            ? []
            : await tx
                .select({ id: payrollComponentVersions.id })
                .from(payrollComponentVersions)
                .where(
                  scoped(scope).where(
                    payrollComponentVersions,
                    and(
                      inArray(payrollComponentVersions.id, versionIds),
                      eq(payrollComponentVersions.isExample, true),
                    ),
                  ),
                );
        const employeeIds = [...new Set(slips.map((slip) => slip.employeeId))];
        const employeeRefs = new Map<string, { displayName: string; employeeNo: string }>();
        for (const employeeId of employeeIds) {
          const ref = await this.employees.getEmployeeRef(tx, scope, employeeId);
          employeeRefs.set(employeeId, {
            displayName: ref.displayName,
            employeeNo: ref.employeeNo,
          });
        }
        const paidPayoutIds = [
          ...new Set(
            slips.map((slip) => slip.paidPayoutId).filter((id): id is string => id !== null),
          ),
        ];
        const payoutNumbers = new Map<string, string | null>();
        if (paidPayoutIds.length > 0) {
          const payoutRows = await tx
            .select({ id: payouts.id, number: payouts.number })
            .from(payouts)
            .where(scoped(scope).where(payouts, inArray(payouts.id, paidPayoutIds)));
          for (const row of payoutRows) payoutNumbers.set(row.id, row.number);
        }
        const bankLast4ByEmployee = new Map<string, string | null>();
        if (reportKey === 'net_pay_bank_list') {
          for (const employeeId of employeeIds) {
            const account = await this.bankAccounts.primaryAccountFor(tx, scope, employeeId);
            bankLast4ByEmployee.set(employeeId, account?.last4 ?? null);
          }
        }
        const linesBySlip = new Map<string, { componentId: string; amount: string }[]>();
        for (const line of lines) {
          const list = linesBySlip.get(line.payslipId) ?? [];
          list.push({ componentId: line.componentId, amount: line.amount });
          linesBySlip.set(line.payslipId, list);
        }
        const reportSlips: PayrollReportSlip[] = slips.map((slip) => {
          const employee = employeeRefs.get(slip.employeeId);
          return {
            payslipId: slip.id,
            employeeName: employee?.displayName ?? '',
            employeeCode: employee?.employeeNo ?? '',
            gross: slip.gross,
            deductions: slip.deductions,
            net: slip.net,
            lines: linesBySlip.get(slip.id) ?? [],
            bankLast4:
              reportKey === 'net_pay_bank_list'
                ? (bankLast4ByEmployee.get(slip.employeeId) ?? null)
                : null,
            paidPayoutNumber:
              slip.paidPayoutId === null ? null : (payoutNumbers.get(slip.paidPayoutId) ?? null),
          };
        });
        const dto = buildPayrollReport(reportKey, {
          isExample: exampleRows.length > 0,
          components,
          slips: reportSlips,
        });
        if (query.export === '1') {
          for (const run of runs) {
            await this.audit.record(tx, {
              action: 'payroll.report.exported',
              entityType: 'payroll_runs',
              entityId: run.id,
              after: { key: reportKey, rows: dto.rows.length },
            });
          }
        }
        return dto;
        // READ_ONLY is lazy audit locking, not SQL READ ONLY. An export only appends its audit event; the append
        // takes the chain lock. Business rows are never written or locked on this GET (F12 coordinator ruling).
      },
      READ_ONLY,
    );
  }
}
