import {
  PeopleVersionBodySchema,
  RoleKeySchema,
  type BuildPayrollRegisterBody,
  type ListPayrollRegistersQuery,
  type PayrollInputLineDto,
  type PayrollInputExceptionDto,
  type PayrollRegisterDetailDto,
  type PayrollRegisterDto,
  type RegisterReopenRequestBody,
  type WaivePayrollExceptionBody,
  type RoleKey,
} from '@bos/contracts';
import {
  attendancePeriods,
  employees,
  payrollInputExceptions,
  payrollInputLines,
  payrollInputRegisters,
  rolePermissions,
  scoped,
  users,
} from '@bos/db';
import { REGISTER_LINE_KINDS, registerDigest, type RegisterLine } from '@bos/people-rules';
import { can } from '../../platform/authz/can';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { UserDirectory } from '../../platform/authz/user-directory';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { NotifyService } from '../../platform/notify/notify.service';
import { AttendancePeriodsAdminService } from '../attendance/periods/periods-admin.service';
import { AttendancePeriodsService } from '../attendance/periods/periods.service';
import { displayNameOf } from '../employees/employees.rules';
import { PayrollInputsCaller } from './payroll-inputs.caller';
import {
  documentNumberOf,
  forbidden,
  notFound,
  payrollInputsDbError,
  periodLabelOf,
  periodNotLocked,
  registerConflict,
  registerExists,
  registerHasBlockers,
  registerLocked,
  secondPersonRequired,
} from './payroll-inputs.rules';
import { PayrollRegisterBuilder } from './register-builder';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;
type RegisterRow = typeof payrollInputRegisters.$inferSelect;
type ExceptionRow = typeof payrollInputExceptions.$inferSelect;
interface Ref {
  id: string;
  employeeNo: string;
  displayName: string;
  userId: string | null;
}
interface KeptWaiver {
  waivedBy: string;
  waivedAt: Date;
  waiveReason: string;
}

const staleVersion = () =>
  new ConflictException('This record was changed by someone else; reload it and try again');
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const lineKindIndex = (kind: string) => {
  const index = (REGISTER_LINE_KINDS as readonly string[]).indexOf(kind);
  return index === -1 ? REGISTER_LINE_KINDS.length : index;
};

@Injectable()
export class PayrollRegistersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollInputsCaller,
    private readonly periods: AttendancePeriodsService,
    private readonly periodsAdmin: AttendancePeriodsAdminService,
    private readonly builder: PayrollRegisterBuilder,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly users: UserDirectory,
  ) {}

  async list(
    query: ListPayrollRegistersQuery,
  ): Promise<{ items: PayrollRegisterDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const filter =
          query.periodId === undefined
            ? undefined
            : eq(payrollInputRegisters.periodId, query.periodId);
        const rows = await tx
          .select()
          .from(payrollInputRegisters)
          .where(scoped(scope).where(payrollInputRegisters, filter))
          .orderBy(desc(payrollInputRegisters.createdAt), asc(payrollInputRegisters.id))
          .limit(query.limit)
          .offset(query.offset);
        const [totalRow] = await tx
          .select({ total: count() })
          .from(payrollInputRegisters)
          .where(scoped(scope).where(payrollInputRegisters, filter));
        return {
          items: await this.summaries(tx, scope, rows),
          total: Number(totalRow?.total ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  async detail(id: string): Promise<PayrollRegisterDetailDto> {
    const { scope, actor } = this.caller.current();
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.readDetail(tx, scope, id),
      READ_ONLY,
    );
  }

  async build(body: BuildPayrollRegisterBody): Promise<PayrollRegisterDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const period = await this.periods.getPeriod(tx, scope, body.periodId);
        if (period.status !== 'locked') throw periodNotLocked();
        const [live] = await tx
          .select({ id: payrollInputRegisters.id })
          .from(payrollInputRegisters)
          .where(
            scoped(scope).where(
              payrollInputRegisters,
              and(
                eq(payrollInputRegisters.periodId, period.id),
                inArray(payrollInputRegisters.status, ['draft', 'locked']),
              ),
            ),
          )
          .limit(1);
        if (live !== undefined) throw registerExists();
        const [next] = await tx
          .select({ maxVersion: max(payrollInputRegisters.versionNo) })
          .from(payrollInputRegisters)
          .where(
            scoped(scope).where(
              payrollInputRegisters,
              eq(payrollInputRegisters.periodId, period.id),
            ),
          );
        const versionNo = Number(next?.maxVersion ?? 0) + 1;
        const [row] = await tx
          .insert(payrollInputRegisters)
          .values({
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            periodId: period.id,
            versionNo,
            builtBy: principal.userId,
          })
          .returning();
        if (row === undefined) throw new Error('payroll register insert returned no row');
        const built = await this.builder.build(tx, scope, period);
        await this.writeBuilt(tx, scope, row.id, built, new Map());
        return await this.readDetail(tx, scope, row.id);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  async rebuild(id: string, body: PeopleVersionBody): Promise<PayrollRegisterDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.load(tx, scope, id, true);
        if (row.version !== body.expectedVersion) throw staleVersion();
        if (row.status !== 'draft') throw registerLocked();
        const period = await this.periods.getPeriod(tx, scope, row.periodId);
        if (period.status !== 'locked') throw periodNotLocked();
        const keptRows = await tx
          .select({
            employeeId: payrollInputExceptions.employeeId,
            code: payrollInputExceptions.code,
            waivedBy: payrollInputExceptions.waivedBy,
            waivedAt: payrollInputExceptions.waivedAt,
            waiveReason: payrollInputExceptions.waiveReason,
          })
          .from(payrollInputExceptions)
          .where(
            scoped(scope).where(
              payrollInputExceptions,
              and(
                eq(payrollInputExceptions.registerId, id),
                sql`${payrollInputExceptions.waivedBy} is not null`,
              ),
            ),
          );
        const keep = new Map<string, KeptWaiver>();
        for (const ex of keptRows) {
          if (ex.waivedBy !== null && ex.waivedAt !== null && ex.waiveReason !== null) {
            keep.set(`${ex.employeeId ?? ''}|${ex.code}`, {
              waivedBy: ex.waivedBy,
              waivedAt: ex.waivedAt,
              waiveReason: ex.waiveReason,
            });
          }
        }
        await tx
          .delete(payrollInputExceptions)
          .where(
            scoped(scope).where(payrollInputExceptions, eq(payrollInputExceptions.registerId, id)),
          );
        await tx
          .delete(payrollInputLines)
          .where(scoped(scope).where(payrollInputLines, eq(payrollInputLines.registerId, id)));
        const built = await this.builder.build(tx, scope, period);
        await this.writeBuilt(tx, scope, id, built, keep);
        await updateVersioned(tx, payrollInputRegisters, id, body.expectedVersion, {
          builtAt: new Date(),
          builtBy: principal.userId,
          updatedAt: new Date(),
        });
        return await this.readDetail(tx, scope, id);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  async waive(
    exceptionId: string,
    body: WaivePayrollExceptionBody,
  ): Promise<PayrollRegisterDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const [ex] = await tx
          .select()
          .from(payrollInputExceptions)
          .where(
            scoped(scope).where(payrollInputExceptions, eq(payrollInputExceptions.id, exceptionId)),
          )
          .for('update');
        if (ex === undefined) throw notFound('Exception');
        const reg = await this.load(tx, scope, ex.registerId, true);
        if (reg.status !== 'draft') throw registerLocked();
        if (ex.waivedBy !== null) throw registerConflict('This exception is already waived.');
        const now = new Date();
        await updateVersioned(tx, payrollInputExceptions, ex.id, body.expectedVersion, {
          waivedBy: principal.userId,
          waivedAt: now,
          waiveReason: body.reason,
          updatedAt: now,
        });
        await this.audit.record(tx, {
          action: 'payroll_input.exception.waived',
          entityType: 'payroll_input_exceptions',
          entityId: ex.id,
          meta: { reason: body.reason },
        });
        return await this.readDetail(tx, scope, reg.id);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  async lock(id: string, body: PeopleVersionBody): Promise<PayrollRegisterDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const row = await this.load(tx, scope, id, true);
        if (row.version !== body.expectedVersion) throw staleVersion();
        if (row.status !== 'draft') throw registerLocked();
        const period = await this.periods.getPeriod(tx, scope, row.periodId);
        if (period.status !== 'locked') throw periodNotLocked();
        const [openRow] = await tx
          .select({ open: sql<number>`count(*)::int` })
          .from(payrollInputExceptions)
          .where(
            scoped(scope).where(
              payrollInputExceptions,
              and(
                eq(payrollInputExceptions.registerId, id),
                eq(payrollInputExceptions.severity, 'blocker'),
                isNull(payrollInputExceptions.waivedBy),
              ),
            ),
          );
        const open = Number(openRow?.open ?? 0);
        if (open > 0) throw registerHasBlockers(open);
        const holders = await this.lockHolders(tx, scope);
        holders.delete(principal.userId);
        if (row.builtBy === principal.userId && holders.size > 0) throw secondPersonRequired();
        const lines = await tx
          .select({
            employeeId: payrollInputLines.employeeId,
            kind: payrollInputLines.kind,
            unit: payrollInputLines.unit,
            quantity: payrollInputLines.quantity,
            amountNpr: payrollInputLines.amountNpr,
            sourceType: payrollInputLines.sourceType,
            sourceId: payrollInputLines.sourceId,
            note: payrollInputLines.note,
          })
          .from(payrollInputLines)
          .where(scoped(scope).where(payrollInputLines, eq(payrollInputLines.registerId, id)));
        const digest = registerDigest(lines as RegisterLine[]);
        const now = new Date();
        await updateVersioned(tx, payrollInputRegisters, id, body.expectedVersion, {
          status: 'locked',
          lockedAt: now,
          lockedBy: principal.userId,
          sourceDigest: digest,
          updatedAt: now,
        });
        await this.audit.record(tx, {
          action: 'payroll_input.register.locked',
          entityType: 'payroll_input_registers',
          entityId: id,
          meta: { sourceDigest: digest },
        });
        const label = periodLabelOf(period.bsYear, period.bsMonth);
        const documentNumber = documentNumberOf(label, row.versionNo);
        const [actorRow] = await tx
          .select({ displayName: users.displayName })
          .from(users)
          .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, principal.userId)))
          .limit(1);
        const actorName = actorRow?.displayName ?? '';
        for (const role of await this.readerRoles(tx, scope)) {
          await this.notify.notifyRole(tx, role, {
            title: 'Payroll inputs locked',
            body: `${actorName} locked the payroll inputs for ${documentNumber}.`,
            link: `/payroll-inputs/${id}`,
            email: {
              template: 'people.register.locked',
              vars: { actorName, documentNumber, linkPath: `/payroll-inputs/${id}` },
            },
            dedupeKey: `people.register.locked:${id}`,
          });
        }
        return await this.readDetail(tx, scope, id);
      });
    } catch (error) {
      throw payrollInputsDbError(error) ?? error;
    }
  }

  async requestReopen(
    id: string,
    body: RegisterReopenRequestBody,
    idempotencyKey: string,
  ): Promise<PayrollRegisterDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    const current = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.load(tx, scope, id, false);
        if (row.version !== body.expectedVersion) throw staleVersion();
        if (row.status !== 'locked')
          throw registerConflict('Only a locked register can be reopened.');
        const [period] = await tx
          .select({ version: attendancePeriods.version })
          .from(attendancePeriods)
          .where(scoped(scope).where(attendancePeriods, eq(attendancePeriods.id, row.periodId)))
          .limit(1);
        if (period === undefined) throw notFound('Attendance period');
        return { periodId: row.periodId, periodVersion: period.version };
      },
      READ_ONLY,
    );
    if (body.scope === 'period_and_register' && !can(principal, 'attendance.period.lock').allowed) {
      throw forbidden('Reopening the attendance period also needs the right to lock periods.');
    }
    await this.periodsAdmin.requestReopen(
      current.periodId,
      {
        expectedVersion: current.periodVersion,
        scope: body.scope,
        reason: body.reason,
      },
      idempotencyKey,
    );
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.readDetail(tx, scope, id),
      READ_ONLY,
    );
  }

  /** Shared with the port and the listener: the DTO of one register, read in the caller's transaction. */
  async readDetail(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<PayrollRegisterDetailDto> {
    const row = await this.load(tx, scope, id, false);
    const [dto] = await this.summaries(tx, scope, [row]);
    if (dto === undefined) throw notFound('Payroll register');
    const lineRows = await tx
      .select()
      .from(payrollInputLines)
      .where(scoped(scope).where(payrollInputLines, eq(payrollInputLines.registerId, id)))
      .orderBy(
        asc(payrollInputLines.employeeId),
        asc(payrollInputLines.kind),
        asc(payrollInputLines.sourceId),
      );
    const exceptionRows = await tx
      .select()
      .from(payrollInputExceptions)
      .where(scoped(scope).where(payrollInputExceptions, eq(payrollInputExceptions.registerId, id)))
      .orderBy(
        asc(payrollInputExceptions.severity),
        asc(payrollInputExceptions.code),
        sql`${payrollInputExceptions.employeeId} asc nulls first`,
      );
    const refs = await this.refs(tx, scope, [
      ...lineRows.map((l) => l.employeeId),
      ...exceptionRows.map((e) => e.employeeId).filter((id): id is string => id !== null),
    ]);
    const lines: PayrollInputLineDto[] = lineRows
      .map((row) => ({
        id: row.id,
        registerId: row.registerId,
        employeeId: row.employeeId,
        kind: row.kind,
        quantity: row.quantity,
        unit: row.unit,
        amountNpr: row.amountNpr,
        sourceType: row.sourceType,
        sourceId: row.sourceId,
        sourceSnapshot: row.sourceSnapshot,
        note: row.note,
        createdAt: row.createdAt.toISOString(),
        employee: refs.get(row.employeeId)!,
      }))
      .sort(
        (a, b) =>
          compareText(a.employeeId, b.employeeId) ||
          lineKindIndex(a.kind) - lineKindIndex(b.kind) ||
          compareText(a.sourceId ?? '', b.sourceId ?? ''),
      );
    const exceptions: PayrollInputExceptionDto[] = exceptionRows.map((row) => ({
      id: row.id,
      registerId: row.registerId,
      employeeId: row.employeeId,
      code: row.code,
      severity: row.severity,
      detail: row.detail,
      waivedBy: row.waivedBy,
      waivedAt: row.waivedAt?.toISOString() ?? null,
      waiveReason: row.waiveReason,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      employee: row.employeeId === null ? null : (refs.get(row.employeeId) ?? null),
    }));
    return { ...dto, lines, exceptions };
  }

  private async load(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: boolean,
  ): Promise<RegisterRow> {
    const query = tx
      .select()
      .from(payrollInputRegisters)
      .where(scoped(scope).where(payrollInputRegisters, eq(payrollInputRegisters.id, id)));
    const [row] = lock ? await query.for('update') : await query;
    if (row === undefined) throw notFound('Payroll register');
    return row;
  }

  private async summaries(
    tx: DbTransaction,
    scope: TxScope,
    rows: RegisterRow[],
  ): Promise<PayrollRegisterDto[]> {
    if (rows.length === 0) return [];
    const registerIds = rows.map((r) => r.id);
    const periodIds = [...new Set(rows.map((r) => r.periodId))];
    const periodRows = await tx
      .select({
        id: attendancePeriods.id,
        periodStart: attendancePeriods.periodStart,
        periodEnd: attendancePeriods.periodEnd,
        bsYear: attendancePeriods.bsYear,
        bsMonth: attendancePeriods.bsMonth,
      })
      .from(attendancePeriods)
      .where(scoped(scope).where(attendancePeriods, inArray(attendancePeriods.id, periodIds)));
    const periodById = new Map(periodRows.map((p) => [p.id, p]));
    const employeeRows = await tx
      .select({
        registerId: payrollInputLines.registerId,
        employees: sql<number>`count(distinct ${payrollInputLines.employeeId})::int`,
      })
      .from(payrollInputLines)
      .where(
        scoped(scope).where(payrollInputLines, inArray(payrollInputLines.registerId, registerIds)),
      )
      .groupBy(payrollInputLines.registerId);
    const employeeByRegister = new Map(
      employeeRows.map((r) => [r.registerId, Number(r.employees)]),
    );
    const blockerRows = await tx
      .select({
        registerId: payrollInputExceptions.registerId,
        openBlockers: sql<number>`count(*)::int`,
      })
      .from(payrollInputExceptions)
      .where(
        scoped(scope).where(
          payrollInputExceptions,
          and(
            inArray(payrollInputExceptions.registerId, registerIds),
            eq(payrollInputExceptions.severity, 'blocker'),
            isNull(payrollInputExceptions.waivedBy),
          ),
        ),
      )
      .groupBy(payrollInputExceptions.registerId);
    const blockerByRegister = new Map(
      blockerRows.map((r) => [r.registerId, Number(r.openBlockers)]),
    );
    const userIds = [
      ...new Set(
        rows.flatMap((r) => (r.lockedBy === null ? [r.builtBy] : [r.builtBy, r.lockedBy])),
      ),
    ];
    const userRows =
      userIds.length === 0
        ? []
        : await tx
            .select({ id: users.id, displayName: users.displayName })
            .from(users)
            .where(and(eq(users.tenantId, scope.tenantId), inArray(users.id, userIds)));
    const userName = new Map(userRows.map((u) => [u.id, u.displayName ?? '']));
    return rows.map((row) => {
      const period = periodById.get(row.periodId);
      if (period === undefined) throw new Error('payroll register: period row vanished');
      return {
        id: row.id,
        periodId: row.periodId,
        versionNo: row.versionNo,
        status: row.status,
        builtAt: row.builtAt.toISOString(),
        builtBy: row.builtBy,
        lockedAt: row.lockedAt?.toISOString() ?? null,
        lockedBy: row.lockedBy,
        sourceDigest: row.sourceDigest,
        reopenReason: row.reopenReason,
        consumedRefId: row.consumedRefId,
        consumedAt: row.consumedAt?.toISOString() ?? null,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        periodLabel: periodLabelOf(period.bsYear, period.bsMonth),
        periodStart: period.periodStart,
        periodEnd: period.periodEnd,
        employees: employeeByRegister.get(row.id) ?? 0,
        openBlockers: blockerByRegister.get(row.id) ?? 0,
        consumed: row.consumedRefId !== null,
        builtByName: userName.get(row.builtBy) ?? '',
        lockedByName: row.lockedBy === null ? null : (userName.get(row.lockedBy) ?? ''),
      };
    });
  }

  private async writeBuilt(
    tx: DbTransaction,
    scope: TxScope,
    registerId: string,
    built: Awaited<ReturnType<PayrollRegisterBuilder['build']>>,
    keep: Map<string, KeptWaiver>,
  ): Promise<void> {
    if (built.lines.length > 0) {
      await tx.insert(payrollInputLines).values(
        built.lines.map((line) => ({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          registerId,
          employeeId: line.employeeId,
          kind: line.kind,
          quantity: line.quantity,
          unit: line.unit,
          amountNpr: line.amountNpr,
          sourceType: line.sourceType as never,
          sourceId: line.sourceId,
          sourceSnapshot: line.sourceSnapshot,
          note: line.note,
        })),
      );
    }
    if (built.exceptions.length > 0) {
      await tx.insert(payrollInputExceptions).values(
        built.exceptions.map((ex) => {
          const kept = keep.get(`${ex.employeeId ?? ''}|${ex.code}`);
          return {
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            registerId,
            employeeId: ex.employeeId,
            code: ex.code as never,
            severity: ex.severity,
            detail: ex.detail,
            ...(kept === undefined
              ? {}
              : {
                  waivedBy: kept.waivedBy,
                  waivedAt: kept.waivedAt,
                  waiveReason: kept.waiveReason,
                }),
          };
        }),
      );
    }
  }

  private async lockHolders(tx: DbTransaction, scope: TxScope): Promise<Set<string>> {
    const roles = await this.rolesWithPermission(tx, scope, 'payroll_input.lock');
    const holders = new Set<string>();
    for (const role of roles) {
      for (const userId of await this.users.userIdsWithRole(scope, role, tx)) {
        holders.add(userId);
      }
    }
    return holders;
  }

  private async readerRoles(tx: DbTransaction, scope: TxScope): Promise<RoleKey[]> {
    return await this.rolesWithPermission(tx, scope, 'payroll_input.read');
  }

  private async rolesWithPermission(
    tx: DbTransaction,
    scope: TxScope,
    permission: 'payroll_input.lock' | 'payroll_input.read',
  ): Promise<RoleKey[]> {
    const rows = await tx
      .selectDistinct({ roleKey: rolePermissions.roleKey })
      .from(rolePermissions)
      .where(
        and(
          eq(rolePermissions.tenantId, scope.tenantId),
          eq(rolePermissions.permission, permission),
        ),
      );
    const roles = new Set<RoleKey>(['founder']);
    for (const row of rows) {
      const parsed = RoleKeySchema.safeParse(row.roleKey);
      if (parsed.success) roles.add(parsed.data);
    }
    return [...roles];
  }

  private async refs(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<Map<string, Ref>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await tx
      .select({
        id: employees.id,
        employeeNo: employees.employeeNo,
        legalName: employees.legalName,
        preferredName: employees.preferredName,
        userId: employees.userId,
      })
      .from(employees)
      .where(scoped(scope).where(employees, inArray(employees.id, unique)));
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          employeeNo: row.employeeNo,
          displayName: displayNameOf(row),
          userId: row.userId,
        },
      ]),
    );
  }
}
