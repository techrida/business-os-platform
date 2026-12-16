// Payslip publication and "My payslips" (P7 unit F31). Publish/unpublish are audited, idempotent commands on a
// locked run of live books; a payslip file opens only for its own employee after a fresh sign-in, audited.
import type {
  MyPayslipDto,
  MyPayslipListQuery,
  PayrollRunDetailDto,
  PayslipListQuery,
  PayslipRowDto,
  PublishPayslipsBody,
  UnpublishPayslipsBody,
} from '@bos/contracts';
import {
  documentVersions,
  employees,
  fiscalPeriods,
  glBooks,
  payrollExceptions,
  payrollRuns,
  payslips,
  scoped,
} from '@bos/db';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, exists, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { principal, type Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, requestTx, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import type { DownloadHandle } from '../../../platform/documents/documents.service';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { EventsService } from '../../../platform/events/events.service';
import { escapeLike } from '../../../platform/list/search-page';
import { NotifyService } from '../../../platform/notify/notify.service';
import { PayrollError } from '../config/payroll-components.service';
import { PayrollRunsService } from '../runs/payroll-runs.service';
import { PayslipRenderNudge } from './payslip-render.nudge';
import {
  MY_PAYSLIPS_PATH,
  PAYSLIP_OWNER_TYPE,
  payslipPublishedDedupe,
} from './payslips.constants';

/** F32 sets this to read `paid_payout_id`; until then nothing is paid. */
export interface PayslipPaidReader {
  paidIds(
    tx: DbTransaction,
    scope: TxScope,
    payslipIds: readonly string[],
  ): Promise<ReadonlySet<string>>;
}

const DEFAULT_PAID: PayslipPaidReader = {
  paidIds: () => Promise.resolve(new Set<string>()),
};

export interface PayslipsCallerInfo {
  scope: TxScope;
  actor: Actor;
  principal: Principal;
}

/** Who is calling the payslip routes, read from the request store. A class so tests can switch the caller. */
@Injectable()
export class PayslipsCaller {
  current(): PayslipsCallerInfo {
    const { scope, actor } = requestTx();
    return { scope, actor, principal: principal() };
  }
}

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });

const notFound = (message: string) => new NotFoundException({ code: 'not_found', message });

const invalidTransition = (message: string) => new ConflictException({ code: 'invalid_transition', message });

const staleRun = () =>
  new ConflictException({
    code: 'conflict',
    message: 'This payroll run changed since you opened it',
  });

const joinedRun = and(
  eq(payrollRuns.tenantId, payslips.tenantId),
  eq(payrollRuns.organizationId, payslips.organizationId),
  eq(payrollRuns.id, payslips.runId),
);

const newestCleanVersion = (tx: DbTransaction) =>
  tx
    .select({ one: sql`1` })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.tenantId, payslips.tenantId),
        eq(documentVersions.documentId, payslips.documentId),
        eq(documentVersions.status, 'clean'),
        sql`${documentVersions.version} = (
          SELECT max(v.version) FROM app.document_versions v
          WHERE v.tenant_id = ${payslips.tenantId} AND v.document_id = ${payslips.documentId}
        )`,
      ),
    );

function rowDto(row: {
  payslip: typeof payslips.$inferSelect;
  employeeName: string;
  employeeCode: string;
  periodName: string;
}): PayslipRowDto {
  const p = row.payslip;
  return {
    id: p.id,
    runId: p.runId,
    employeeId: p.employeeId,
    gross: p.gross,
    deductions: p.deductions,
    net: p.net,
    status: p.status,
    documentId: p.documentId,
    publishedAt: p.publishedAt?.toISOString() ?? null,
    publishedBy: p.publishedBy,
    unpublishedAt: p.unpublishedAt?.toISOString() ?? null,
    unpublishReason: p.unpublishReason,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    employeeName: row.employeeName,
    employeeCode: row.employeeCode,
    periodName: row.periodName,
  };
}

@Injectable()
export class PayslipsService {
  private paidReader: PayslipPaidReader = DEFAULT_PAID;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayslipsCaller,
    private readonly runs: PayrollRunsService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly events: EventsService,
    private readonly documents: DocumentsService,
    private readonly render: PayslipRenderNudge,
  ) {}

  setPaidReader(reader: PayslipPaidReader): void {
    this.paidReader = reader;
  }

  async publish(
    runId: string,
    body: PublishPayslipsBody,
    key: string,
  ): Promise<PayrollRunDetailDto> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    let ids: string[] = [];
    await withTx(this.db, scope, actor, async (tx) => {
      await withIdempotency(
        tx,
        {
          command: 'payslip.publish',
          key,
          body: { id: runId, body, organizationId: scope.organizationId },
        },
        async () => {
          const result = await this.publishWork(tx, scope, actor, runId, body);
          ids = result.payslipIds;
          return { status: 200, response: { id: runId } };
        },
      );
    });
    await this.notify.nudge();
    await this.render.nudgeMany(scope, ids);
    return this.runs.get(runId);
  }

  async unpublish(
    runId: string,
    body: UnpublishPayslipsBody,
    key: string,
  ): Promise<PayrollRunDetailDto> {
    const { scope, actor } = this.caller.current();
    this.requireUser(actor);
    await withTx(this.db, scope, actor, async (tx) => {
      await withIdempotency(
        tx,
        {
          command: 'payslip.unpublish',
          key,
          body: { id: runId, body, organizationId: scope.organizationId },
        },
        async () => {
          await this.unpublishWork(tx, scope, runId, body);
          return { status: 200, response: { id: runId } };
        },
      );
    });
    return this.runs.get(runId);
  }

  async list(query: PayslipListQuery): Promise<{ rows: PayslipRowDto[]; total: number }> {
    const { scope, actor, principal: p } = this.caller.current();
    this.requireUser(actor);
    if (p.orgKind !== 'staff' || p.status !== 'active') throw forbidden('no_permission');
    if (
      !can(p, 'payroll.payslip.publish').allowed &&
      !can(p, 'payroll.run.read').allowed
    ) {
      throw forbidden('no_permission');
    }
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const employeeName = sql<string>`coalesce(nullif(btrim(${employees.preferredName}), ''), ${employees.legalName})`;
        const conditions: SQL[] = [];
        if (query.runId !== undefined) conditions.push(eq(payslips.runId, query.runId));
        if (query.fiscalPeriodId !== undefined) {
          conditions.push(eq(payrollRuns.fiscalPeriodId, query.fiscalPeriodId));
        }
        if (query.status !== undefined) conditions.push(eq(payslips.status, query.status));
        if (query.q !== undefined) {
          const pattern = `%${escapeLike(query.q)}%`;
          const match = or(
            ilike(employees.legalName, pattern),
            ilike(employees.employeeNo, pattern),
          );
          if (match !== undefined) conditions.push(match);
        }
        const where = scoped(scope).where(
          payslips,
          conditions.length === 0 ? undefined : and(...conditions),
        );
        const rows = await tx
          .select({
            payslip: payslips,
            employeeName,
            employeeCode: employees.employeeNo,
            periodName: fiscalPeriods.name,
          })
          .from(payslips)
          .innerJoin(payrollRuns, joinedRun)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, payslips.tenantId),
              eq(employees.organizationId, payslips.organizationId),
              eq(employees.id, payslips.employeeId),
            ),
          )
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, payrollRuns.tenantId),
              eq(fiscalPeriods.organizationId, payrollRuns.organizationId),
              eq(fiscalPeriods.id, payrollRuns.fiscalPeriodId),
            ),
          )
          .where(where)
          .orderBy(desc(fiscalPeriods.endDate), asc(employees.legalName), asc(payslips.id))
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ n: count() })
          .from(payslips)
          .innerJoin(payrollRuns, joinedRun)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, payslips.tenantId),
              eq(employees.organizationId, payslips.organizationId),
              eq(employees.id, payslips.employeeId),
            ),
          )
          .where(where);
        return { rows: rows.map(rowDto), total: Number(totalRow?.n ?? 0) };
      },
      READ_ONLY,
    );
  }

  async mine(query: MyPayslipListQuery): Promise<{ rows: MyPayslipDto[]; total: number }> {
    const { scope, actor, principal: p } = this.caller.current();
    this.requireUser(actor);
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const employeeId = await this.myEmployeeId(tx, scope, p);
        if (employeeId === null) return { rows: [], total: 0 };
        const where = scoped(scope).where(
          payslips,
          and(
            eq(payslips.employeeId, employeeId),
            eq(payslips.status, 'published'),
            eq(payrollRuns.status, 'locked'),
          ),
        );
        const rows = await tx
          .select({
            id: payslips.id,
            periodName: fiscalPeriods.name,
            periodEnd: fiscalPeriods.endDate,
            gross: payslips.gross,
            deductions: payslips.deductions,
            net: payslips.net,
            publishedAt: payslips.publishedAt,
            documentReady: sql<boolean>`(${payslips.documentId} IS NOT NULL AND ${exists(
              newestCleanVersion(tx),
            )})`,
          })
          .from(payslips)
          .innerJoin(payrollRuns, joinedRun)
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, payrollRuns.tenantId),
              eq(fiscalPeriods.organizationId, payrollRuns.organizationId),
              eq(fiscalPeriods.id, payrollRuns.fiscalPeriodId),
            ),
          )
          .where(where)
          .orderBy(desc(fiscalPeriods.endDate))
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ n: count() })
          .from(payslips)
          .innerJoin(payrollRuns, joinedRun)
          .where(where);
        const paid = await this.paidReader.paidIds(
          tx,
          scope,
          rows.map((row) => row.id),
        );
        return {
          rows: rows.map((row) => ({
            id: row.id,
            periodName: row.periodName,
            periodEnd: row.periodEnd,
            gross: row.gross,
            deductions: row.deductions,
            net: row.net,
            publishedAt: row.publishedAt!.toISOString(),
            documentReady: row.documentReady,
            paid: paid.has(row.id),
          })),
          total: Number(totalRow?.n ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  async openMine(payslipId: string): Promise<DownloadHandle> {
    const { scope, actor, principal: p } = this.caller.current();
    this.requireUser(actor);
    const found = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const employeeId = await this.myEmployeeId(tx, scope, p);
        if (employeeId === null) return null;
        const [row] = await tx
          .select({ documentId: payslips.documentId })
          .from(payslips)
          .innerJoin(payrollRuns, joinedRun)
          .where(
            scoped(scope).where(
              payslips,
              and(
                eq(payslips.id, payslipId),
                eq(payslips.employeeId, employeeId),
                eq(payslips.status, 'published'),
                eq(payrollRuns.status, 'locked'),
              ),
            ),
          )
          .limit(1);
        return row === undefined ? null : { documentId: row.documentId };
      },
      READ_ONLY,
    );
    if (found === null) throw notFound('Payslip not found');
    const { documentId } = found;
    if (documentId === null) {
      throw new PayrollError('payslip_document_pending', 'The payslip file is still being prepared');
    }
    let link: { url: string; expiresAt: string };
    try {
      link = await this.documents.issueLinkForOwner(
        scope,
        { ownerType: PAYSLIP_OWNER_TYPE, ownerId: payslipId },
        documentId,
      );
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw new PayrollError(
          'payslip_document_pending',
          'The payslip file is still being prepared',
        );
      }
      throw error;
    }
    const token = link.url.slice('/v1/files/'.length);
    const file = await this.documents.openDownload(token);
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.audit.record(tx, {
          action: 'payroll.payslip.downloaded',
          entityType: 'payslips',
          entityId: payslipId,
        });
      },
      READ_ONLY,
    );
    return file;
  }

  private requireUser(actor: Actor): void {
    if (actor.kind !== 'user') throw forbidden('no_permission');
  }

  private async myEmployeeId(
    tx: DbTransaction,
    scope: TxScope,
    p: Principal,
  ): Promise<string | null> {
    const [row] = await tx
      .select({ id: employees.id })
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.userId, p.userId)))
      .orderBy(
        sql`CASE WHEN ${employees.status} <> 'exited' THEN 0 ELSE 1 END`,
        desc(employees.createdAt),
      )
      .limit(1);
    return row?.id ?? null;
  }

  private async lockRun(
    tx: DbTransaction,
    scope: TxScope,
    runId: string,
    notLockedMessage: string,
  ) {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, runId)))
      .for('update');
    if (run === undefined) throw notFound('Payroll run not found');
    return { run, notLockedMessage };
  }

  private async publishWork(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    runId: string,
    body: PublishPayslipsBody,
  ): Promise<{ payslipIds: string[] }> {
    const { run, notLockedMessage } = await this.lockRun(
      tx,
      scope,
      runId,
      'Only a locked payroll run can be published',
    );
    if (run.version !== body.expectedVersion) throw staleRun();
    if (run.status !== 'locked') {
      throw new PayrollError('payroll_run_not_locked', notLockedMessage);
    }
    const [books] = await tx
      .select({ state: glBooks.state })
      .from(glBooks)
      .where(scoped(scope).where(glBooks))
      .limit(1);
    const [example] = await tx
      .select({ id: payrollExceptions.id })
      .from(payrollExceptions)
      .where(
        scoped(scope).where(
          payrollExceptions,
          and(
            eq(payrollExceptions.runId, run.id),
            eq(payrollExceptions.code, 'EXAMPLE_CONFIG'),
          ),
        ),
      )
      .limit(1);
    if (run.isTrial || books?.state !== 'live' || example !== undefined) {
      throw new PayrollError(
        'payroll_run_trial',
        'This is a trial run; its payslips cannot be published',
      );
    }
    if (run.preparedBy === actor.id) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'You cannot publish payslips of a run you prepared',
        reason: 'separation_of_duties',
      });
    }
    const now = new Date();
    const updated = await tx
      .update(payslips)
      .set({
        status: 'published',
        publishedAt: now,
        publishedBy: actor.id,
        updatedAt: now,
      })
      .where(
        scoped(scope).where(
          payslips,
          and(eq(payslips.runId, run.id), inArray(payslips.status, ['final', 'unpublished'])),
        ),
      )
      .returning({ id: payslips.id, employeeId: payslips.employeeId });
    if (updated.length === 0) {
      throw invalidTransition('Every payslip of this run is already published');
    }
    await tx
      .update(payrollRuns)
      .set({ version: run.version + 1, updatedAt: now })
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, run.id)));
    const [period] = await tx
      .select({ name: fiscalPeriods.name })
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, run.fiscalPeriodId)))
      .limit(1);
    if (period === undefined) throw new Error('fiscal period not found for payroll run');
    const employeeIds = [...new Set(updated.map((row) => row.employeeId))];
    const employeeRows = await tx
      .select({ id: employees.id, userId: employees.userId })
      .from(employees)
      .where(scoped(scope).where(employees, inArray(employees.id, employeeIds)));
    const users = new Map(
      employeeRows
        .filter((row): row is { id: string; userId: string } => row.userId !== null)
        .map((row) => [row.id, row.userId]),
    );
    for (const p of updated) {
      await this.audit.record(tx, {
        action: 'payroll.payslip.published',
        entityType: 'payslips',
        entityId: p.id,
        meta: { runId: run.id, notify: String(body.notify) },
      });
      await this.events.publish(tx, {
        type: 'payslip.published',
        entityId: p.id,
        payload: { payslipId: p.id, periodName: period.name },
      });
      const userId = users.get(p.employeeId);
      if (userId !== undefined) {
        await this.notify.notifyUser(tx, {
          userId,
          title: 'Your payslip is ready',
          body: `Payslip for ${period.name}`,
          link: MY_PAYSLIPS_PATH,
          dedupeKey: payslipPublishedDedupe(p.id),
          ...(body.notify
            ? {
                email: {
                  template: 'payroll.payslip_ready' as const,
                  vars: { periodName: period.name, linkPath: MY_PAYSLIPS_PATH },
                },
              }
            : {}),
        });
      }
    }
    return { payslipIds: updated.map((row) => row.id) };
  }

  private async unpublishWork(
    tx: DbTransaction,
    scope: TxScope,
    runId: string,
    body: UnpublishPayslipsBody,
  ): Promise<void> {
    const { run, notLockedMessage } = await this.lockRun(
      tx,
      scope,
      runId,
      'Payslips of this run cannot be changed: the run is not locked',
    );
    if (run.version !== body.expectedVersion) throw staleRun();
    if (run.status !== 'locked') {
      throw new PayrollError('payroll_run_not_locked', notLockedMessage);
    }
    let targets: { id: string; status: string }[];
    if (body.payslipIds !== undefined) {
      const rows = await tx
        .select({ id: payslips.id, status: payslips.status })
        .from(payslips)
        .where(
          scoped(scope).where(
            payslips,
            and(eq(payslips.runId, run.id), inArray(payslips.id, body.payslipIds)),
          ),
        )
        .for('update');
      const byId = new Map(rows.map((row) => [row.id, row]));
      targets = [];
      for (const id of body.payslipIds) {
        const row = byId.get(id);
        if (row === undefined) throw notFound('Payslip not found');
        if (row.status !== 'published') {
          throw invalidTransition(`A ${row.status} payslip cannot be unpublished`);
        }
        targets.push(row);
      }
    } else {
      targets = await tx
        .select({ id: payslips.id, status: payslips.status })
        .from(payslips)
        .where(
          scoped(scope).where(
            payslips,
            and(eq(payslips.runId, run.id), eq(payslips.status, 'published')),
          ),
        )
        .for('update');
      if (targets.length === 0) {
        throw invalidTransition('No payslip of this run is published');
      }
    }
    const now = new Date();
    await tx
      .update(payslips)
      .set({
        status: 'unpublished',
        unpublishedAt: now,
        unpublishReason: body.reason,
        updatedAt: now,
      })
      .where(
        scoped(scope).where(
          payslips,
          and(
            eq(payslips.runId, run.id),
            inArray(
              payslips.id,
              targets.map((row) => row.id),
            ),
          ),
        ),
      );
    await tx
      .update(payrollRuns)
      .set({ version: run.version + 1, updatedAt: now })
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, run.id)));
    for (const target of targets) {
      await this.audit.record(tx, {
        action: 'payroll.payslip.unpublished',
        entityType: 'payslips',
        entityId: target.id,
        meta: { runId: run.id, reason: body.reason },
      });
    }
  }
}
