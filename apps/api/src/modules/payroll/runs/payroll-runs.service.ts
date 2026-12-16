// Payroll runs service (P7 unit F30): create, calculate, submit, approve-lock, cancel, supersede and reads.
import { randomUUID } from 'node:crypto';

import {
  PAYROLL_EXCEPTION_TEXT,
  PAYROLL_RUN_DOCUMENT_TYPE,
  type CreatePayrollRunBody,
  type PayrollExceptionDto,
  type PayrollRunDetailDto,
  type PayrollRunDto,
  type PayrollRunListQuery,
  type PayrollRunTotals,
  type PayslipDetailDto,
  type PayslipLineDto,
  type PayslipPageQuery,
  type PayslipRowDto,
  type ReasonVersionBody,
  type VersionBody,
} from '@bos/contracts';
import {
  approvalRequests,
  employees,
  fiscalPeriods,
  glBooks,
  payrollComponents,
  payrollExceptions,
  payrollRuns,
  payslipLines,
  payslips,
  postingEvents,
  scoped,
  users,
} from '@bos/db';
import { moneyToString, parseMoney } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { and, asc, count, desc, eq, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { nudgeWithin } from '../../../platform/queue/nudge-timeout';
import { ApprovalsService } from '../../approvals/requests.service';
import { kathmanduDay } from '../../invoices/invoice-support';
import { LedgerService } from '../../ledger/ledger.service';
import { PayrollError } from '../config/payroll-components.service';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import { PayrollCalculator, type FiscalPeriodRow } from './payroll-calculator';
import {
  canTransition,
  EMPTY_TOTALS,
  lockedEventComponents,
  type ComponentTotal,
} from './payroll-runs.rules';
import { PAYROLL_CALCULATE_JOB, PAYROLL_QUEUE, payrollCalculateJobId } from './payroll.constants';
import { PayrollRunsCaller } from './payroll-runs.caller';

export type PayrollRunRow = typeof payrollRuns.$inferSelect;

export interface PayrollRunLifecycleHook {
  key: string;
  /** Inside the lock transaction, after the run is `locked`, its payslips `final` and the register marked consumed. */
  onLocked(tx: DbTransaction, scope: TxScope, run: PayrollRunRow): Promise<void>;
  /** Inside the transaction that starts a supersede AND the one that approves it, before any change. Throws to refuse. */
  beforeSupersede(tx: DbTransaction, scope: TxScope, run: PayrollRunRow): Promise<void>;
}

export interface PayrollRunPaymentsReader {
  /** Payslips of the run that a confirmed payout paid. F32 sets it; 0 until then. */
  paidCount(tx: DbTransaction, scope: TxScope, runId: string): Promise<number>;
}

const DEFAULT_PAYMENTS: PayrollRunPaymentsReader = {
  paidCount: () => Promise.resolve(0),
};

class NoEligibleApprover extends Error {}

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

const notFound = (message = 'Payroll run not found') =>
  new NotFoundException({ code: 'not_found', message });

const invalidTransition = (message: string) =>
  new ConflictException({ code: 'invalid_transition', message });

const staleRun = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This payroll run changed since you opened it',
  });

function pgConstraint(error: unknown): string | undefined {
  for (
    let e: unknown = error, depth = 0;
    typeof e === 'object' && e !== null && depth < 3;
    depth++
  ) {
    const { code, constraint, cause } = e as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (code === '23505' && typeof constraint === 'string') return constraint;
    e = cause;
  }
  return undefined;
}

function displayNameOf(preferredName: string | null, legalName: string | null): string {
  const preferred = preferredName?.trim();
  if (preferred) return preferred;
  return legalName ?? '';
}

@Injectable()
export class PayrollRunsService {
  private readonly log = new Logger(PayrollRunsService.name);
  private payments: PayrollRunPaymentsReader = DEFAULT_PAYMENTS;
  private readonly hooks: PayrollRunLifecycleHook[] = [];

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollRunsCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly ledger: LedgerService,
    private readonly inputs: PayrollInputsPort,
    private readonly calculator: PayrollCalculator,
    @InjectQueue(PAYROLL_QUEUE) private readonly queue: Queue,
  ) {}

  setPaymentsReader(reader: PayrollRunPaymentsReader): void {
    this.payments = reader;
  }

  registerLifecycleHook(hook: PayrollRunLifecycleHook): void {
    if (this.hooks.some((existing) => existing.key === hook.key)) {
      throw new Error(`payroll run hook ${hook.key} registered twice`);
    }
    this.hooks.push(hook);
  }

  list(query: PayrollRunListQuery): Promise<{ rows: PayrollRunDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const conditions: SQL[] = [];
        if (query.fiscalPeriodId !== undefined) {
          conditions.push(eq(payrollRuns.fiscalPeriodId, query.fiscalPeriodId));
        }
        if (query.status !== undefined) conditions.push(eq(payrollRuns.status, query.status));
        const where = scoped(scope).where(
          payrollRuns,
          conditions.length === 0 ? undefined : and(...conditions),
        );
        const rows = await tx
          .select()
          .from(payrollRuns)
          .where(where)
          .orderBy(desc(payrollRuns.createdAt), desc(payrollRuns.runVersion))
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx.select({ n: count() }).from(payrollRuns).where(where);
        const dtos: PayrollRunDto[] = [];
        for (const row of rows) {
          const periodName = await this.periodName(tx, scope, row.fiscalPeriodId);
          const preparedByName = await this.preparerName(tx, scope, row.preparedBy);
          const calculating = await this.isCalculating(row.id);
          dtos.push(this.runDto(row, periodName, preparedByName, calculating));
        }
        return { rows: dtos, total: Number(totalRow?.n ?? 0) };
      },
      READ_ONLY,
    );
  }

  get(id: string): Promise<PayrollRunDetailDto> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const run = await this.findRun(tx, scope, id);
        return await this.detail(tx, scope, run);
      },
      READ_ONLY,
    );
  }

  create(body: CreatePayrollRunBody, key: string): Promise<PayrollRunDetailDto> {
    return this.commandAndRead('payroll_run.create', key, null, body, async (tx, scope, actor) => {
      const [period] = await tx
        .select()
        .from(fiscalPeriods)
        .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, body.fiscalPeriodId)))
        .limit(1);
      if (period === undefined) throw notFound('Period not found');
      const register = await this.inputs.getLockedRegister(
        tx,
        scope,
        period.startDate,
        period.endDate,
      );
      if (register === null) {
        throw new PayrollError(
          'payroll_register_not_locked',
          `The payroll inputs of ${period.name} are not locked yet`,
          { fiscalPeriodId: body.fiscalPeriodId },
        );
      }
      const liveMessage = `A ${body.kind} payroll run for ${period.name} already exists`;
      const [live] = await tx
        .select({ id: payrollRuns.id })
        .from(payrollRuns)
        .where(
          scoped(scope).where(
            payrollRuns,
            and(
              eq(payrollRuns.fiscalPeriodId, body.fiscalPeriodId),
              eq(payrollRuns.kind, body.kind),
              sql`${payrollRuns.status} not in ('cancelled', 'superseded')`,
            ),
          ),
        )
        .limit(1);
      if (live !== undefined) {
        throw new PayrollError('payroll_run_exists', liveMessage, { runId: live.id });
      }
      if (register.consumedRefId !== null) {
        throw new ConflictException({
          code: 'register_consumed',
          message: 'The payroll inputs of this month were already used by a locked run',
        });
      }
      const [maxRow] = await tx
        .select({ max: sql<number>`coalesce(max(${payrollRuns.runVersion}), 0)::int` })
        .from(payrollRuns)
        .where(
          scoped(scope).where(
            payrollRuns,
            and(
              eq(payrollRuns.fiscalPeriodId, body.fiscalPeriodId),
              eq(payrollRuns.kind, body.kind),
            ),
          ),
        );
      const runVersion = Number(maxRow?.max ?? 0) + 1;
      const [books] = await tx
        .select({ state: glBooks.state })
        .from(glBooks)
        .where(scoped(scope).where(glBooks))
        .limit(1);
      const isTrial = body.isTrial || (books?.state ?? 'setup') !== 'live';
      let runId: string;
      try {
        const [inserted] = await tx
          .insert(payrollRuns)
          .values({
            ...scope,
            fiscalPeriodId: body.fiscalPeriodId,
            runVersion,
            kind: body.kind,
            isTrial,
            inputRegisterId: register.id,
            inputRegisterVersion: register.versionNo,
            preparedBy: actor.id,
          })
          .returning({ id: payrollRuns.id });
        if (inserted === undefined) throw new Error('payroll run insert returned no row');
        runId = inserted.id;
      } catch (error) {
        if (pgConstraint(error) === 'payroll_runs_tenant_org_period_kind_live_unique') {
          const [existing] = await tx
            .select({ id: payrollRuns.id })
            .from(payrollRuns)
            .where(
              scoped(scope).where(
                payrollRuns,
                and(
                  eq(payrollRuns.fiscalPeriodId, body.fiscalPeriodId),
                  eq(payrollRuns.kind, body.kind),
                  sql`${payrollRuns.status} not in ('cancelled', 'superseded')`,
                ),
              ),
            )
            .limit(1);
          throw new PayrollError('payroll_run_exists', liveMessage, {
            runId: existing?.id ?? '',
          });
        }
        throw error;
      }
      await this.audit.record(tx, {
        action: 'payroll.run.created',
        entityType: 'payroll_runs',
        entityId: runId,
        meta: { kind: body.kind, runVersion: String(runVersion), isTrial: String(isTrial) },
      });
      return runId;
    });
  }

  calculate(id: string, body: VersionBody, key: string): Promise<PayrollRunDetailDto> {
    return this.commandAndRead('payroll_run.calculate', key, id, body, async (tx, scope) => {
      const run = await this.lockRun(tx, scope, id);
      if (run.version !== body.expectedVersion) throw staleRun();
      if (!canTransition(run.status, 'calculate')) {
        throw invalidTransition(`A ${run.status} payroll run cannot be calculated`);
      }
      if (await this.isCalculating(id)) {
        throw new PayrollError(
          'payroll_calculation_running',
          'The calculation of this run is still running',
        );
      }
      await tx
        .update(payrollRuns)
        .set({ version: run.version + 1, updatedAt: new Date() })
        .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)));
      return id;
    });
  }

  private async enqueueCalculation(id: string, scope: TxScope, actor: Actor): Promise<void> {
    const data = {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      payrollRunId: id,
      actorId: actor.id,
    };
    await nudgeWithin(
      this.log,
      `payroll calculation nudge: run=${id}`,
      () =>
        this.queue.add(PAYROLL_CALCULATE_JOB, data, {
          jobId: payrollCalculateJobId(id),
          removeOnComplete: true,
          removeOnFail: true,
        }),
      (error) =>
        this.log.warn(
          `payroll calculation nudge failed: run=${id} ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }

  exceptions(id: string): Promise<PayrollExceptionDto[]> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.findRun(tx, scope, id);
        const rows = await tx
          .select({
            exception: payrollExceptions,
            legalName: employees.legalName,
            preferredName: employees.preferredName,
          })
          .from(payrollExceptions)
          .leftJoin(
            employees,
            and(
              eq(employees.tenantId, payrollExceptions.tenantId),
              eq(employees.organizationId, payrollExceptions.organizationId),
              eq(employees.id, payrollExceptions.employeeId),
            ),
          )
          .where(scoped(scope).where(payrollExceptions, eq(payrollExceptions.runId, id)));
        const mapped = rows.map(({ exception, legalName, preferredName }) => ({
          id: exception.id,
          runId: exception.runId,
          employeeId: exception.employeeId,
          code: exception.code,
          detail: exception.detail,
          severity: exception.severity,
          resolved: exception.resolved,
          resolvedBy: exception.resolvedBy,
          resolvedAt: exception.resolvedAt === null ? null : exception.resolvedAt.toISOString(),
          createdAt: exception.createdAt.toISOString(),
          updatedAt: exception.updatedAt.toISOString(),
          employeeName:
            exception.employeeId === null ? null : displayNameOf(preferredName, legalName),
          reasonText: PAYROLL_EXCEPTION_TEXT[exception.code],
        }));
        mapped.sort((a, b) => {
          const rankA = a.severity === 'blocks' ? 0 : 1;
          const rankB = b.severity === 'blocks' ? 0 : 1;
          if (rankA !== rankB) return rankA - rankB;
          return (a.employeeName ?? '').localeCompare(b.employeeName ?? '');
        });
        return mapped;
      },
      READ_ONLY,
    );
  }

  payslips(id: string, query: PayslipPageQuery): Promise<{ rows: PayslipRowDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const run = await this.findRun(tx, scope, id);
        const periodName = await this.periodName(tx, scope, run.fiscalPeriodId);
        const employeeName = sql<string>`coalesce(nullif(btrim(${employees.preferredName}), ''), ${employees.legalName})`;
        const rows = await tx
          .select({
            payslip: payslips,
            employeeName,
            employeeCode: employees.employeeNo,
          })
          .from(payslips)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, payslips.tenantId),
              eq(employees.organizationId, payslips.organizationId),
              eq(employees.id, payslips.employeeId),
            ),
          )
          .where(scoped(scope).where(payslips, eq(payslips.runId, id)))
          .orderBy(asc(employeeName))
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ n: count() })
          .from(payslips)
          .where(scoped(scope).where(payslips, eq(payslips.runId, id)));
        return {
          rows: rows.map(({ payslip, employeeName: name, employeeCode }) => ({
            id: payslip.id,
            runId: payslip.runId,
            employeeId: payslip.employeeId,
            gross: payslip.gross,
            deductions: payslip.deductions,
            net: payslip.net,
            status: payslip.status,
            documentId: payslip.documentId,
            publishedAt: payslip.publishedAt?.toISOString() ?? null,
            publishedBy: payslip.publishedBy,
            unpublishedAt: payslip.unpublishedAt?.toISOString() ?? null,
            unpublishReason: payslip.unpublishReason,
            createdAt: payslip.createdAt.toISOString(),
            updatedAt: payslip.updatedAt.toISOString(),
            employeeName: name,
            employeeCode,
            periodName,
          })),
          total: Number(totalRow?.n ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  payslip(id: string, payslipId: string): Promise<PayslipDetailDto> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const run = await this.findRun(tx, scope, id);
        const periodName = await this.periodName(tx, scope, run.fiscalPeriodId);
        const employeeName = sql<string>`coalesce(nullif(btrim(${employees.preferredName}), ''), ${employees.legalName})`;
        const [row] = await tx
          .select({
            payslip: payslips,
            employeeName,
            employeeCode: employees.employeeNo,
          })
          .from(payslips)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, payslips.tenantId),
              eq(employees.organizationId, payslips.organizationId),
              eq(employees.id, payslips.employeeId),
            ),
          )
          .where(
            scoped(scope).where(payslips, and(eq(payslips.id, payslipId), eq(payslips.runId, id))),
          )
          .limit(1);
        if (row === undefined) throw notFound('Payslip not found');
        const lineRows = await tx
          .select({ line: payslipLines, component: payrollComponents })
          .from(payslipLines)
          .innerJoin(
            payrollComponents,
            and(
              eq(payrollComponents.tenantId, payslipLines.tenantId),
              eq(payrollComponents.organizationId, payslipLines.organizationId),
              eq(payrollComponents.id, payslipLines.componentId),
            ),
          )
          .where(scoped(scope).where(payslipLines, eq(payslipLines.payslipId, payslipId)))
          .orderBy(asc(payrollComponents.sort), asc(payrollComponents.code));
        const lines: PayslipLineDto[] = lineRows.map(({ line, component }) => ({
          id: line.id,
          payslipId: line.payslipId,
          componentId: line.componentId,
          componentVersionId: line.componentVersionId,
          inputs: line.inputs,
          amount: line.amount,
          createdAt: line.createdAt.toISOString(),
          code: component.code,
          name: component.name,
          kind: component.kind,
        }));
        return {
          id: row.payslip.id,
          runId: row.payslip.runId,
          employeeId: row.payslip.employeeId,
          gross: row.payslip.gross,
          deductions: row.payslip.deductions,
          net: row.payslip.net,
          status: row.payslip.status,
          documentId: row.payslip.documentId,
          publishedAt: row.payslip.publishedAt?.toISOString() ?? null,
          publishedBy: row.payslip.publishedBy,
          unpublishedAt: row.payslip.unpublishedAt?.toISOString() ?? null,
          unpublishReason: row.payslip.unpublishReason,
          createdAt: row.payslip.createdAt.toISOString(),
          updatedAt: row.payslip.updatedAt.toISOString(),
          employeeName: row.employeeName,
          employeeCode: row.employeeCode,
          periodName,
          lines,
        };
      },
      READ_ONLY,
    );
  }

  submit(id: string, body: VersionBody, key: string): Promise<PayrollRunDetailDto> {
    return this.commandAndRead('payroll_run.submit', key, id, body, async (tx, scope, actor) => {
      const run = await this.lockRun(tx, scope, id);
      if (run.version !== body.expectedVersion) throw staleRun();
      if (!canTransition(run.status, 'submit')) {
        throw invalidTransition(`A ${run.status} payroll run cannot be submitted`);
      }
      if (await this.isCalculating(id)) {
        throw new PayrollError(
          'payroll_calculation_running',
          'The calculation of this run is still running',
        );
      }
      const pendingExceptions = await tx
        .select({ code: payrollExceptions.code })
        .from(payrollExceptions)
        .where(
          scoped(scope).where(
            payrollExceptions,
            and(
              eq(payrollExceptions.runId, id),
              eq(payrollExceptions.resolved, false),
              eq(payrollExceptions.severity, 'blocks'),
            ),
          ),
        )
        .orderBy(asc(payrollExceptions.code));
      if (pendingExceptions.length > 0) {
        const codes = [...new Set(pendingExceptions.map((row) => row.code))];
        throw new PayrollError(
          'payroll_run_has_blockers',
          `${pendingExceptions.length} problem(s) stop this run; fix them and calculate again`,
          { codes: codes.join(',') },
        );
      }
      if (!run.isTrial) {
        const [example] = await tx
          .select({ id: payrollExceptions.id })
          .from(payrollExceptions)
          .where(
            scoped(scope).where(
              payrollExceptions,
              and(
                eq(payrollExceptions.runId, id),
                eq(payrollExceptions.resolved, false),
                eq(payrollExceptions.code, 'EXAMPLE_CONFIG'),
              ),
            ),
          )
          .limit(1);
        if (example !== undefined) {
          throw new PayrollError(
            'payroll_run_example_config',
            'This run uses payroll settings that are still examples; mark it as a trial run or have them signed off',
          );
        }
      }
      const period = await this.loadPeriod(tx, scope, run.fiscalPeriodId);
      const currentHash = await this.calculator.hashNow(tx, scope, run, period);
      if (currentHash !== run.configHash) {
        throw new PayrollError(
          'payroll_run_stale',
          'Settings or inputs changed since the calculation; calculate again',
        );
      }
      const totals = this.totalsOf(run);
      const approval = await this.approvals.submit(tx, {
        documentType: PAYROLL_RUN_DOCUMENT_TYPE,
        documentId: run.id,
        documentNumber: `${period.name} v${run.runVersion}`,
        title: `Payroll run ${period.name}`,
        snapshot: {
          action: 'lock',
          kind: run.kind,
          periodName: period.name,
          runVersion: run.runVersion,
          employees: totals.employees,
          isTrial: run.isTrial,
        },
        facts: { action: 'lock', kind: run.kind },
        requesterUserId: actor.id,
        submittedByUserId: actor.id,
        sodUserIds: [run.preparedBy, actor.id],
      });
      if (approval.status === 'blocked') throw new NoEligibleApprover();
      const now = new Date();
      await tx
        .update(payrollRuns)
        .set({
          status: 'pending_approval',
          approvalRequestId: approval.requestId,
          version: run.version + 1,
          updatedAt: now,
        })
        .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)));
      await this.audit.record(tx, {
        action: 'payroll.run.submitted',
        entityType: 'payroll_runs',
        entityId: id,
        meta: { action: 'lock', requestId: approval.requestId },
      });
      if ((approval.status as string) === 'approved') {
        await this.decide(tx, run.id, 'approved');
      }
      return id;
    });
  }

  cancel(id: string, body: ReasonVersionBody, key: string): Promise<PayrollRunDetailDto> {
    return this.commandAndRead('payroll_run.cancel', key, id, body, async (tx, scope) => {
      const run = await this.lockRun(tx, scope, id);
      if (run.version !== body.expectedVersion) throw staleRun();
      if (!canTransition(run.status, 'cancel')) {
        throw invalidTransition(`A ${run.status} payroll run cannot be cancelled`);
      }
      await tx
        .update(payrollRuns)
        .set({
          status: 'cancelled',
          version: run.version + 1,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)));
      await this.audit.record(tx, {
        action: 'payroll.run.cancelled',
        entityType: 'payroll_runs',
        entityId: id,
        meta: { reason: body.reason },
      });
      return id;
    });
  }

  supersede(id: string, body: ReasonVersionBody, key: string): Promise<PayrollRunDetailDto> {
    return this.commandAndRead('payroll_run.supersede', key, id, body, async (tx, scope, actor) => {
      const run = await this.lockRun(tx, scope, id);
      if (run.version !== body.expectedVersion) throw staleRun();
      if (!canTransition(run.status, 'supersede')) {
        throw invalidTransition(`A ${run.status} payroll run cannot be superseded`);
      }
      for (const hook of this.hooks) await hook.beforeSupersede(tx, scope, run);
      if ((await this.payments.paidCount(tx, scope, id)) > 0) {
        throw new PayrollError(
          'payroll_run_paid',
          'A payslip of this run is already paid; correct it in the next month',
        );
      }
      if (run.approvalRequestId !== null) {
        const [pending] = await tx
          .select({ status: approvalRequests.status })
          .from(approvalRequests)
          .where(
            scoped(scope).where(approvalRequests, eq(approvalRequests.id, run.approvalRequestId)),
          )
          .limit(1);
        if (pending?.status === 'pending' || pending?.status === 'blocked') {
          throw invalidTransition(
            'A locked payroll run that is waiting for approval cannot be superseded again',
          );
        }
      }
      const period = await this.loadPeriod(tx, scope, run.fiscalPeriodId);
      const approval = await this.approvals.submit(tx, {
        documentType: PAYROLL_RUN_DOCUMENT_TYPE,
        documentId: run.id,
        documentNumber: `${period.name} v${run.runVersion}`,
        title: `Payroll run ${period.name}`,
        snapshot: {
          action: 'supersede',
          kind: run.kind,
          periodName: period.name,
          runVersion: run.runVersion,
          reason: body.reason,
        },
        facts: { action: 'supersede', kind: run.kind },
        requesterUserId: actor.id,
        submittedByUserId: actor.id,
        sodUserIds: [actor.id],
      });
      if (approval.status === 'blocked') throw new NoEligibleApprover();
      await tx
        .update(payrollRuns)
        .set({
          approvalRequestId: approval.requestId,
          version: run.version + 1,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)));
      await this.audit.record(tx, {
        action: 'payroll.run.submitted',
        entityType: 'payroll_runs',
        entityId: id,
        meta: { action: 'supersede', requestId: approval.requestId, reason: body.reason },
      });
      if ((approval.status as string) === 'approved') {
        await this.decide(tx, run.id, 'approved');
      }
      return id;
    });
  }

  async decide(
    tx: DbTransaction,
    runId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope, actorId, actorKind } = await readTxContext(tx);
    const actor: Actor = {
      kind: actorKind as Actor['kind'],
      id: actorId,
      correlationId: randomUUID(),
    };
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, runId)))
      .for('update');
    if (run === undefined) throw new Error(`payroll run ${runId} not found`);
    const now = new Date();
    if (run.status === 'pending_approval') {
      if (outcome === 'approved') {
        const period = await this.loadPeriod(tx, scope, run.fiscalPeriodId);
        const register = await this.inputs.getLockedRegister(
          tx,
          scope,
          period.startDate,
          period.endDate,
        );
        if (register !== null) {
          if (register.consumedRefId === null) {
            await this.inputs.markConsumed(tx, scope, run.inputRegisterId, run.id);
          } else if (register.consumedRefId !== run.id) {
            const [consumer] = await tx
              .select({
                status: payrollRuns.status,
                fiscalPeriodId: payrollRuns.fiscalPeriodId,
                kind: payrollRuns.kind,
              })
              .from(payrollRuns)
              .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, register.consumedRefId)))
              .limit(1);
            const sameChain =
              consumer !== undefined &&
              consumer.status === 'superseded' &&
              consumer.fiscalPeriodId === run.fiscalPeriodId &&
              consumer.kind === run.kind;
            if (!sameChain) {
              await this.inputs.markConsumed(tx, scope, run.inputRegisterId, run.id);
            }
          }
        }
        await tx
          .update(payslips)
          .set({ status: 'final', updatedAt: now })
          .where(scoped(scope).where(payslips, eq(payslips.runId, run.id)));
        const [lockedRun] = await tx
          .update(payrollRuns)
          .set({
            status: 'locked',
            lockedAt: now,
            version: run.version + 1,
            updatedAt: now,
          })
          .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, run.id)))
          .returning();
        if (lockedRun === undefined) throw new Error(`payroll run ${run.id} was not locked`);
        for (const hook of this.hooks) await hook.onLocked(tx, scope, lockedRun);
        if (!run.isTrial) {
          const totalsRows = await tx
            .select({
              componentId: payslipLines.componentId,
              kind: payrollComponents.kind,
              amount: sql<string>`sum(${payslipLines.amount})::text`,
            })
            .from(payslipLines)
            .innerJoin(
              payslips,
              and(
                eq(payslips.tenantId, payslipLines.tenantId),
                eq(payslips.organizationId, payslipLines.organizationId),
                eq(payslips.id, payslipLines.payslipId),
              ),
            )
            .innerJoin(
              payrollComponents,
              and(
                eq(payrollComponents.tenantId, payslipLines.tenantId),
                eq(payrollComponents.organizationId, payslipLines.organizationId),
                eq(payrollComponents.id, payslipLines.componentId),
              ),
            )
            .where(scoped(scope).where(payslipLines, eq(payslips.runId, run.id)))
            .groupBy(payslipLines.componentId, payrollComponents.kind);
          const componentTotals: ComponentTotal[] = totalsRows.map((row) => ({
            componentId: row.componentId,
            kind: row.kind,
            amount: row.amount,
          }));
          const [netRow] = await tx
            .select({ net: sql<string>`coalesce(sum(${payslips.net}), 0)::text` })
            .from(payslips)
            .where(scoped(scope).where(payslips, eq(payslips.runId, run.id)));
          const netTotal = moneyToString(parseMoney(netRow?.net ?? '0'));
          await this.ledger.recordPosting(tx, scope, actor, {
            eventType: 'finance.payroll_run.locked',
            sourceType: 'payroll_run',
            sourceId: run.id,
            accountingDate: period.endDate,
            documentDate: period.endDate,
            documentNumber: `Payroll ${period.name} v${run.runVersion}`,
            currency: 'NPR',
            fxRate: '1',
            components: lockedEventComponents(componentTotals, netTotal),
          });
        }
        await this.audit.record(tx, {
          action: 'payroll.run.locked',
          entityType: 'payroll_runs',
          entityId: run.id,
        });
      } else {
        await tx
          .update(payrollRuns)
          .set({ status: 'calculated', version: run.version + 1, updatedAt: now })
          .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, run.id)));
        await this.audit.record(tx, {
          action: 'payroll.run.returned',
          entityType: 'payroll_runs',
          entityId: run.id,
          meta: { outcome },
        });
      }
      return;
    }
    if (run.status === 'locked') {
      if (outcome !== 'approved') return;
      for (const hook of this.hooks) await hook.beforeSupersede(tx, scope, run);
      if (run.approvalRequestId === null) {
        throw new Error(`payroll run ${runId} has no supersede request`);
      }
      const [request] = await tx
        .select({
          requesterUserId: approvalRequests.requesterUserId,
          reason: sql<string>`${approvalRequests.snapshot}->>'reason'`,
        })
        .from(approvalRequests)
        .where(
          scoped(scope).where(approvalRequests, eq(approvalRequests.id, run.approvalRequestId)),
        )
        .limit(1);
      if (request === undefined) {
        throw new Error(`payroll supersede request for run ${runId} not found`);
      }
      const period = await this.loadPeriod(tx, scope, run.fiscalPeriodId);
      await tx
        .update(payrollRuns)
        .set({
          status: 'superseded',
          supersededReason: request.reason,
          version: run.version + 1,
          updatedAt: now,
        })
        .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, run.id)));
      const [lockedEvent] = await tx
        .select({ id: postingEvents.id })
        .from(postingEvents)
        .where(
          scoped(scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'payroll_run'),
              eq(postingEvents.sourceId, run.id),
              eq(postingEvents.event, 'finance.payroll_run.locked'),
            ),
          ),
        )
        .limit(1);
      if (lockedEvent !== undefined) {
        const today = kathmanduDay(new Date());
        await this.ledger.recordPosting(tx, scope, actor, {
          eventType: 'finance.payroll_run.superseded',
          sourceType: 'payroll_run',
          sourceId: run.id,
          accountingDate: today,
          documentDate: today,
          documentNumber: `Payroll ${period.name} v${run.runVersion} replaced`,
          currency: 'NPR',
          fxRate: '1',
          components: [],
          reverses: {
            sourceType: 'payroll_run',
            sourceId: run.id,
            eventType: 'finance.payroll_run.locked',
          },
        });
      }
      const [next] = await tx
        .insert(payrollRuns)
        .values({
          ...scope,
          fiscalPeriodId: run.fiscalPeriodId,
          runVersion: run.runVersion + 1,
          kind: run.kind,
          isTrial: run.isTrial,
          inputRegisterId: run.inputRegisterId,
          inputRegisterVersion: run.inputRegisterVersion,
          preparedBy: request.requesterUserId,
        })
        .returning({ id: payrollRuns.id });
      if (next === undefined) throw new Error('payroll run insert returned no row');
      await this.audit.record(tx, {
        action: 'payroll.run.superseded',
        entityType: 'payroll_runs',
        entityId: run.id,
        meta: { reason: request.reason, newRunId: next.id },
      });
    }
  }

  private requireUser(actor: Actor): void {
    if (actor.kind !== 'user') throw forbidden('no_permission');
  }

  private async commandAndRead(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<string>,
  ): Promise<PayrollRunDetailDto> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    let runId: string;
    try {
      const done = await withTx(this.db, scope, actor, async (tx) => {
        const claimed = await withIdempotency(
          tx,
          { command, key, body: { id, body, organizationId: scope.organizationId } },
          async () => {
            const resultId = await work(tx, scope, actor);
            return { status: 200, response: { id: resultId } };
          },
        );
        return claimed.response;
      });
      runId = done.id;
      if (command === 'payroll_run.calculate') {
        await this.enqueueCalculation(runId, scope, actor);
      }
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new UnprocessableEntityException({
          code: 'NO_ELIGIBLE_APPROVER',
          message: 'This run cannot be sent for approval: nobody can approve it',
        });
      }
      throw error;
    }
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const run = await this.findRun(tx, scope, runId);
        return await this.detail(tx, scope, run);
      },
      READ_ONLY,
    );
  }

  private async findRun(tx: DbTransaction, scope: TxScope, id: string): Promise<PayrollRunRow> {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)))
      .limit(1);
    if (run === undefined) throw notFound();
    return run;
  }

  private async lockRun(tx: DbTransaction, scope: TxScope, id: string): Promise<PayrollRunRow> {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, id)))
      .for('update');
    if (run === undefined) throw notFound();
    return run;
  }

  private async loadPeriod(
    tx: DbTransaction,
    scope: TxScope,
    periodId: string,
  ): Promise<FiscalPeriodRow> {
    const [period] = await tx
      .select()
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, periodId)))
      .limit(1);
    if (period === undefined) throw notFound('Period not found');
    return period;
  }

  private async periodName(tx: DbTransaction, scope: TxScope, periodId: string): Promise<string> {
    const period = await this.loadPeriod(tx, scope, periodId);
    return period.name;
  }

  private async preparerName(tx: DbTransaction, scope: TxScope, userId: string): Promise<string> {
    const [row] = await tx
      .select({ displayName: users.displayName, email: users.email })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, userId)))
      .limit(1);
    return row?.displayName ?? row?.email ?? 'Unknown person';
  }

  private async isCalculating(runId: string): Promise<boolean> {
    const job = await this.queue.getJob(payrollCalculateJobId(runId));
    if (job === undefined || job === null) return false;
    const state = await job.getState();
    return new Set(['waiting', 'active', 'delayed', 'prioritized', 'waiting-children']).has(state);
  }

  private totalsOf(run: PayrollRunRow): PayrollRunTotals {
    return Object.keys(run.totals).length === 0 ? EMPTY_TOTALS : (run.totals as PayrollRunTotals);
  }

  private runDto(
    run: PayrollRunRow,
    periodName: string,
    preparedByName: string,
    calculating: boolean,
  ): PayrollRunDto {
    return {
      id: run.id,
      fiscalPeriodId: run.fiscalPeriodId,
      runVersion: run.runVersion,
      kind: run.kind,
      isTrial: run.isTrial,
      inputRegisterId: run.inputRegisterId,
      inputRegisterVersion: run.inputRegisterVersion,
      status: run.status,
      totals: this.totalsOf(run),
      configHash: run.configHash,
      approvalRequestId: run.approvalRequestId,
      preparedBy: run.preparedBy,
      calculatedAt: run.calculatedAt === null ? null : run.calculatedAt.toISOString(),
      lockedAt: run.lockedAt === null ? null : run.lockedAt.toISOString(),
      supersededReason: run.supersededReason,
      version: run.version,
      createdAt: run.createdAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
      periodName,
      preparedByName,
      calculating,
    };
  }

  private async detail(
    tx: DbTransaction,
    scope: TxScope,
    run: PayrollRunRow,
  ): Promise<PayrollRunDetailDto> {
    const periodName = await this.periodName(tx, scope, run.fiscalPeriodId);
    const preparedByName = await this.preparerName(tx, scope, run.preparedBy);
    const calculating = await this.isCalculating(run.id);
    const severityRows = await tx
      .select({
        severity: payrollExceptions.severity,
        n: sql<number>`count(*)::int`,
      })
      .from(payrollExceptions)
      .where(
        scoped(scope).where(
          payrollExceptions,
          and(eq(payrollExceptions.runId, run.id), eq(payrollExceptions.resolved, false)),
        ),
      )
      .groupBy(payrollExceptions.severity);
    const blockers = Number(severityRows.find((row) => row.severity === 'blocks')?.n ?? 0);
    const warnings = Number(severityRows.find((row) => row.severity === 'warns')?.n ?? 0);
    const [payslipCountRow] = await tx
      .select({ n: count() })
      .from(payslips)
      .where(scoped(scope).where(payslips, eq(payslips.runId, run.id)));
    const [publishedCountRow] = await tx
      .select({ n: count() })
      .from(payslips)
      .where(
        scoped(scope).where(
          payslips,
          and(eq(payslips.runId, run.id), eq(payslips.status, 'published')),
        ),
      );
    const paidCount = await this.payments.paidCount(tx, scope, run.id);
    const [example] = await tx
      .select({ id: payrollExceptions.id })
      .from(payrollExceptions)
      .where(
        scoped(scope).where(
          payrollExceptions,
          and(eq(payrollExceptions.runId, run.id), eq(payrollExceptions.code, 'EXAMPLE_CONFIG')),
        ),
      )
      .limit(1);
    return {
      ...this.runDto(run, periodName, preparedByName, calculating),
      blockers,
      warnings,
      payslipCount: Number(payslipCountRow?.n ?? 0),
      publishedCount: Number(publishedCountRow?.n ?? 0),
      paidCount,
      usesExample: example !== undefined,
    };
  }
}
