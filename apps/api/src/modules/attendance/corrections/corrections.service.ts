import {
  AttendanceCorrectionFactsSchema,
  AttendanceCorrectionSnapshotSchema,
  type AttendanceCorrectionDto,
  type CreateAttendanceCorrectionBody,
  type ListAttendanceCorrectionsQuery,
  type PeopleVersionBodySchema,
  type UpdateAttendanceCorrectionBody,
} from '@bos/contracts';
import { attendanceCorrections, documents, employees, scoped } from '@bos/db';
import { kathmanduDateString } from '@bos/locale';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, type SQL } from 'drizzle-orm';
import type { z } from 'zod';

import { can } from '../../../platform/authz/can';
import { scopeWhereFor } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { loadRecordReaders } from '../../../platform/authz/record-reach';
import { DB, type Db } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { ATTENDANCE_CORRECTION_DOCUMENT_TYPE } from '../../access-settings/access-catalogue';
import { ApprovalsService } from '../../approvals/requests.service';
import { displayNameOf, employeeResource } from '../../employees/employees.rules';
import { EmployeesService } from '../../employees/employees.service';
import { ReportingLineService } from '../../employees/structure/reporting-line.service';
import { AttendanceCaller } from '../attendance.caller';
import { ATTENDANCE_CLOCK } from '../days/attendance-days.service';
import { AttendancePeriodsService } from '../periods/periods.service';
import {
  ATTENDANCE_CORRECTION_OWNER_TYPE,
  CORRECTION_EDITABLE,
  badRequest,
  checkCorrectionInput,
  correctionNotFound,
  correctionNotEditable,
  correctionStatusInvalid,
  employeeNotFound,
  noCorrectionApprover,
} from './corrections.rules';

type PeopleVersionBody = z.infer<typeof PeopleVersionBodySchema>;

export const ATTENDANCE_CORRECTION_SERIES = 'ATC';
export const CORRECTION_SUBMIT_COMMAND = 'attendance.correction.submit';
export type AttendanceCorrectionRow = typeof attendanceCorrections.$inferSelect;

export interface CorrectionHead {
  row: AttendanceCorrectionRow;
  employeeUserId: string | null;
  employeeNo: string;
  legalName: string;
  preferredName: string | null;
}

@Injectable()
export class AttendanceCorrectionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: AttendanceCaller,
    private readonly employees: EmployeesService,
    private readonly reporting: ReportingLineService,
    private readonly periods: AttendancePeriodsService,
    private readonly approvals: ApprovalsService,
    private readonly numbering: NumberingService,
    @Optional() @Inject(ATTENDANCE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async create(body: CreateAttendanceCorrectionBody): Promise<AttendanceCorrectionDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return await withTx(this.db, scope, actor, async (tx) => {
      const employeeId = await this.targetEmployee(tx, scope, principal, body.employeeId);
      const message = checkCorrectionInput(
        {
          workDate: body.workDate,
          kind: body.kind,
          requestedIn: body.requestedIn,
          requestedOut: body.requestedOut,
        },
        now,
      );
      if (message !== null) throw badRequest(message);
      const number = await this.numbering.next(tx, ATTENDANCE_CORRECTION_SERIES, now);
      const [created] = await tx
        .insert(attendanceCorrections)
        .values({
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          number,
          employeeId,
          workDate: body.workDate,
          kind: body.kind,
          requestedIn: toInstant(body.requestedIn),
          requestedOut: toInstant(body.requestedOut),
          reason: body.reason,
          filedBy: principal.userId,
        })
        .returning({ id: attendanceCorrections.id });
      const head = created ? await this.loadHead(tx, scope, created.id, null) : null;
      if (head === null) throw new Error('created attendance correction was not readable');
      return this.toDto(head, []);
    });
  }

  async update(id: string, body: UpdateAttendanceCorrectionBody): Promise<AttendanceCorrectionDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return await withTx(this.db, scope, actor, async (tx) => {
      const head = await this.writable(tx, scope, principal, id);
      if (!CORRECTION_EDITABLE.includes(head.row.status)) throw correctionNotEditable();
      if (
        body.correction.employeeId !== undefined &&
        body.correction.employeeId !== head.row.employeeId
      )
        throw badRequest('A correction cannot move to another person.');
      const message = checkCorrectionInput(
        {
          workDate: body.correction.workDate,
          kind: body.correction.kind,
          requestedIn: body.correction.requestedIn,
          requestedOut: body.correction.requestedOut,
        },
        now,
      );
      if (message !== null) throw badRequest(message);
      await updateVersioned(tx, attendanceCorrections, id, body.expectedVersion, {
        workDate: body.correction.workDate,
        kind: body.correction.kind,
        requestedIn: toInstant(body.correction.requestedIn),
        requestedOut: toInstant(body.correction.requestedOut),
        reason: body.correction.reason,
        updatedAt: now,
      });
      const next = await this.loadHead(tx, scope, id, null);
      if (next === null) throw new Error('updated attendance correction vanished');
      const evidence = await this.evidenceOf(tx, scope, [id]);
      return this.toDto(next, evidence.get(id) ?? []);
    });
  }

  async submit(
    id: string,
    body: PeopleVersionBody,
    idempotencyKey: string,
  ): Promise<AttendanceCorrectionDto> {
    const { scope, actor, principal } = this.caller.current();
    return await withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: CORRECTION_SUBMIT_COMMAND,
          key: idempotencyKey,
          body: { id, ...body },
        },
        async () => ({
          status: 200,
          response: await this.submitInTx(tx, scope, principal, id, body),
        }),
      );
      return done.response;
    });
  }

  async cancel(id: string, body: PeopleVersionBody): Promise<AttendanceCorrectionDto> {
    const { scope, actor, principal } = this.caller.current();
    const now = this.clock();
    return await withTx(this.db, scope, actor, async (tx) => {
      const head = await this.writable(tx, scope, principal, id);
      const status = head.row.status;
      if (status === 'draft' || status === 'returned') {
        await updateVersioned(tx, attendanceCorrections, id, body.expectedVersion, {
          status: 'cancelled',
          updatedAt: now,
        });
      } else if (status === 'submitted' || status === 'manager_approved') {
        await this.approvals.cancel(
          tx,
          head.row.approvalRequestId as string,
          'Cancelled by the employee',
          actor,
        );
        await updateVersioned(tx, attendanceCorrections, id, body.expectedVersion, {
          status: 'cancelled',
          decidedAt: now,
          updatedAt: now,
        });
      } else {
        throw correctionStatusInvalid();
      }
      const next = await this.loadHead(tx, scope, id, null);
      if (next === null) throw new Error('cancelled attendance correction vanished');
      const evidence = await this.evidenceOf(tx, scope, [id]);
      return this.toDto(next, evidence.get(id) ?? []);
    });
  }

  async list(
    query: ListAttendanceCorrectionsQuery,
  ): Promise<{ items: AttendanceCorrectionDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDateString(this.clock());
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const view = query.view ?? 'mine';
        const filters: (SQL | undefined)[] = [
          scopeWhereFor(principal, attendanceCorrections, 'attendance.read'),
        ];
        if (view === 'mine' || view === 'team') {
          const me = await this.employees.employeeForUser(tx, scope, principal.userId);
          if (me === null) return { items: [], total: 0 };
          if (view === 'mine') {
            filters.push(eq(attendanceCorrections.employeeId, me.id));
          } else {
            const ids = await this.reporting.directReportsOf(tx, scope, me.id, today);
            if (ids.length === 0) return { items: [], total: 0 };
            filters.push(inArray(attendanceCorrections.employeeId, ids));
          }
        }
        if (query.employeeId !== undefined)
          filters.push(eq(attendanceCorrections.employeeId, query.employeeId));
        if (query.status !== undefined && query.status.length > 0)
          filters.push(inArray(attendanceCorrections.status, [...query.status]));
        if (query.from !== undefined) filters.push(gte(attendanceCorrections.workDate, query.from));
        if (query.to !== undefined) filters.push(lte(attendanceCorrections.workDate, query.to));
        const where = scoped(scope).where(attendanceCorrections, and(...filters));
        const [totalRow] = await tx
          .select({ total: count() })
          .from(attendanceCorrections)
          .where(where);
        const rows = await tx
          .select({
            row: attendanceCorrections,
            employeeUserId: employees.userId,
            employeeNo: employees.employeeNo,
            legalName: employees.legalName,
            preferredName: employees.preferredName,
          })
          .from(attendanceCorrections)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, attendanceCorrections.tenantId),
              eq(employees.organizationId, attendanceCorrections.organizationId),
              eq(employees.id, attendanceCorrections.employeeId),
            ),
          )
          .where(where)
          .orderBy(desc(attendanceCorrections.workDate), desc(attendanceCorrections.number))
          .limit(query.limit)
          .offset(query.offset);
        const evidence = await this.evidenceOf(
          tx,
          scope,
          rows.map((row) => row.row.id),
        );
        return {
          items: rows.map((head) => this.toDto(head, evidence.get(head.row.id) ?? [])),
          total: Number(totalRow?.total ?? 0),
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<AttendanceCorrectionDto> {
    const { scope, actor, principal } = this.caller.current();
    return await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const head = await this.loadHead(tx, scope, id, null);
        if (head === null || !(await this.mayRead(tx, scope, principal, head)))
          throw correctionNotFound();
        const evidence = await this.evidenceOf(tx, scope, [id]);
        return this.toDto(head, evidence.get(id) ?? []);
      },
      READ_ONLY,
    );
  }

  async loadHead(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    lock: 'update' | 'share' | null,
  ): Promise<CorrectionHead | null> {
    const ensureLocked = async () => {
      if (!lock) return true;
      const [row] = await tx
        .select({ id: attendanceCorrections.id })
        .from(attendanceCorrections)
        .where(scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, id)))
        .for(lock)
        .limit(1);
      return Boolean(row);
    };
    const [row] = await (async () => {
      if (!(await ensureLocked())) return [];
      return await tx
        .select({
          row: attendanceCorrections,
          employeeUserId: employees.userId,
          employeeNo: employees.employeeNo,
          legalName: employees.legalName,
          preferredName: employees.preferredName,
        })
        .from(attendanceCorrections)
        .innerJoin(
          employees,
          and(
            eq(employees.tenantId, attendanceCorrections.tenantId),
            eq(employees.organizationId, attendanceCorrections.organizationId),
            eq(employees.id, attendanceCorrections.employeeId),
          ),
        )
        .where(scoped(scope).where(attendanceCorrections, eq(attendanceCorrections.id, id)))
        .limit(1);
    })();
    return row ?? null;
  }

  async mayRead(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    head: CorrectionHead,
  ): Promise<boolean> {
    const readers = await loadRecordReaders(tx, scope, attendanceCorrections, head.row.id);
    return can(
      principal,
      'attendance.read',
      employeeResource(
        {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          userId: head.employeeUserId,
        },
        readers,
      ),
    ).allowed;
  }

  private async submitInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
    body: PeopleVersionBody,
  ): Promise<AttendanceCorrectionDto> {
    const now = this.clock();
    const today = kathmanduDateString(now);
    const head = await this.writable(tx, scope, principal, id);
    if (!CORRECTION_EDITABLE.includes(head.row.status)) throw correctionNotEditable();
    const message = checkCorrectionInput(
      {
        workDate: head.row.workDate,
        kind: head.row.kind,
        requestedIn: head.row.requestedIn?.toISOString() ?? null,
        requestedOut: head.row.requestedOut?.toISOString() ?? null,
      },
      now,
    );
    if (message !== null) throw badRequest(message);
    const lockedPeriod = await this.periods.isLocked(tx, scope, head.row.workDate);
    const line = await this.reporting.lineManagerFor(tx, scope, head.row.employeeId, today);
    const facts = AttendanceCorrectionFactsSchema.parse({
      lineManagerUserId: line.userId,
      lockedPeriod,
    });
    const name = displayNameOf({
      legalName: head.legalName,
      preferredName: head.preferredName,
    });
    const request = await this.approvals.submit(tx, {
      documentType: ATTENDANCE_CORRECTION_DOCUMENT_TYPE,
      documentId: id,
      documentNumber: head.row.number,
      title: `Attendance correction ${head.row.number}: ${name}, ${head.row.workDate}`,
      snapshot: AttendanceCorrectionSnapshotSchema.parse({
        employeeName: name,
        workDate: head.row.workDate,
        kind: head.row.kind,
        requestedIn: head.row.requestedIn?.toISOString() ?? null,
        requestedOut: head.row.requestedOut?.toISOString() ?? null,
      }),
      facts,
      requesterUserId: head.employeeUserId ?? principal.userId,
      submittedByUserId: principal.userId,
      sodUserIds: [
        ...new Set(
          [head.employeeUserId, principal.userId].filter(
            (value): value is string => value !== null,
          ),
        ),
      ],
    });
    if (request.status === 'blocked') throw noCorrectionApprover();
    await updateVersioned(tx, attendanceCorrections, id, body.expectedVersion, {
      status: 'submitted',
      lockedPeriod,
      approvalRequestId: request.requestId,
      submittedAt: now,
      decidedAt: null,
      updatedAt: now,
    });
    const next = await this.loadHead(tx, scope, id, null);
    if (next === null) throw new Error('submitted attendance correction vanished');
    const evidence = await this.evidenceOf(tx, scope, [id]);
    return this.toDto(next, evidence.get(id) ?? []);
  }

  private ref(scope: TxScope, head: CorrectionHead) {
    return employeeResource({
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      userId: head.employeeUserId,
    });
  }

  private mayWrite(principal: Principal, scope: TxScope, head: CorrectionHead): boolean {
    return can(principal, 'attendance.correct', this.ref(scope, head)).allowed;
  }

  private async writable(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
  ): Promise<CorrectionHead> {
    const head = await this.loadHead(tx, scope, id, 'update');
    if (head === null || !this.mayWrite(principal, scope, head)) throw correctionNotFound();
    return head;
  }

  private async targetEmployee(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    employeeId: string | undefined,
  ): Promise<string> {
    if (employeeId === undefined)
      return (await this.employees.requireEmployeeForUser(tx, scope, principal.userId)).id;
    const employee = await this.employees.getEmployeeRef(tx, scope, employeeId);
    if (
      !can(principal, 'attendance.correct', {
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        ...(employee.userId === null ? {} : { ownerUserId: employee.userId }),
      }).allowed
    )
      throw employeeNotFound();
    return employee.id;
  }

  private toDto(head: CorrectionHead, evidenceIds: readonly string[]): AttendanceCorrectionDto {
    const row = head.row;
    return {
      id: row.id,
      number: row.number,
      employeeId: row.employeeId,
      workDate: row.workDate,
      kind: row.kind,
      requestedIn: row.requestedIn?.toISOString() ?? null,
      requestedOut: row.requestedOut?.toISOString() ?? null,
      reason: row.reason,
      status: row.status,
      approvalRequestId: row.approvalRequestId,
      lockedPeriod: row.lockedPeriod,
      appliedAt: row.appliedAt?.toISOString() ?? null,
      filedBy: row.filedBy,
      submittedAt: row.submittedAt?.toISOString() ?? null,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      employee: {
        id: row.employeeId,
        employeeNo: head.employeeNo,
        displayName: displayNameOf({
          legalName: head.legalName,
          preferredName: head.preferredName,
        }),
        userId: head.employeeUserId,
      },
      evidenceDocumentIds: [...evidenceIds],
    };
  }

  private async evidenceOf(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    if (ids.length === 0) return out;
    const rows = await tx
      .select({ ownerId: documents.ownerId, id: documents.id })
      .from(documents)
      .where(
        scoped(scope).where(
          documents,
          and(
            eq(documents.ownerType, ATTENDANCE_CORRECTION_OWNER_TYPE),
            inArray(documents.ownerId, [...ids]),
            isNull(documents.removedAt),
          ),
        ),
      )
      .orderBy(asc(documents.createdAt));
    for (const row of rows) {
      out.set(row.ownerId, [...(out.get(row.ownerId) ?? []), row.id]);
    }
    return out;
  }
}

function toInstant(value: string | null | undefined): Date | null {
  if (!value) return null;
  return new Date(value);
}
