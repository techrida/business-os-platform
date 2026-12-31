// The employee record (P7 unit H02; US-501, US-106): kept apart from the login user, so a person can be on the books
// with no login, keep their record when the login goes, and come back as a new record on rehire. Reads open a lazy
// (read-only) transaction; every query names the tenant and the entity through scoped(). The lookups for other units
// take the caller's transaction and never open their own.
import {
  EmergencyContactSchema,
  EmployeeAddressSchema,
  matchNumberPattern,
  numberPatternUsesFiscalYear,
  type CreateEmployeeBody,
  type EmployeeDto,
  type EmployeeListItemDto,
  type EmployeeNextNumberDto,
  type EmployeeStatusMoveBody,
  type LinkEmployeeUserBody,
  type ListEmployeesQuery,
  type RecordEmployeeExitBody,
  type RehireEmployeeBody,
  type UpdateEmployeeBody,
  type UpdateEmployeePersonalBody,
} from '@bos/contracts';
import {
  departments,
  employeeIdentifiers,
  employeeManagerAssignments,
  employeePositionAssignments,
  employees,
  idpOrgs,
  scoped,
  userEntities,
  userInviteRequests,
  users,
} from '@bos/db';
import { fiscalYearOf, kathmanduDateString } from '@bos/locale';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  count,
  eq,
  exists,
  getTableColumns,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { ZodType } from 'zod';

import { AuditService } from '../../platform/audit/audit.service';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../platform/db/tx';
import { escapeLike } from '../../platform/list';
import { NumberingService } from '../../platform/settings/numbering.service';
import { readSetting } from '../../platform/settings/settings.service';
import { EmployeesCaller } from './employees.caller';
import { employeeReadRef } from './employees.reach';
import {
  assertStatusMove,
  displayNameOf,
  employeeResource,
  statusAfterExit,
  type EmployeeStatusMove,
} from './employees.rules';
import {
  type EmployeeStructureSummary,
  StructureReadService,
} from './structure/structure-read.service';

/** A read: never writes an audited row, so it does not take the tenant's audit lock (tx.ts:30-37). */
export interface EmployeeRef {
  id: string;
  userId: string | null;
  employeeNo: string;
  displayName: string;
  status: 'onboarding' | 'active' | 'suspended' | 'exited';
  employmentType: string | null;
  gender: string | null;
  joinDate: string | null;
  exitDate: string | null;
}
export type EmployeeRow = typeof employees.$inferSelect;

const employeeNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Employee not found' });

const EMPLOYEE_SERIES_KEY = 'EMP';
const ALREADY_LINKED = 'This login already belongs to another employee record';

/** The keys of a partial body that were sent; a key sent as null stays (it writes NULL). */
function sentKeys<T extends object>(body: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

/** A jsonb value parsed with its contract schema; a value that fails the parse reads as null. */
function parsedOrNull<T>(schema: ZodType<T>, value: unknown): T | null {
  if (value === null || value === undefined) return null;
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** A 23505 on one of the two employee unique keys becomes its 409; anything else is rethrown. */
async function mapUniqueViolation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
    if (pg?.code === '23505' && pg.constraint === 'employees_tenant_org_employee_no_unique')
      throw new ConflictException({
        code: 'employee_no_taken',
        message: 'This employee number is already used in this company',
      });
    if (pg?.code === '23505' && pg.constraint === 'employees_tenant_org_user_live_unique')
      throw new ConflictException({ code: 'user_already_linked', message: ALREADY_LINKED });
    throw error;
  }
}

@Injectable()
export class EmployeesService {
  private readonly numbering = new NumberingService();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: EmployeesCaller,
    private readonly audit: AuditService,
    private readonly structure: StructureReadService,
  ) {}

  /** The next employee number the numbering pattern would issue, read-only (it does not take the counter). */
  async nextNumber(): Promise<EmployeeNextNumberDto> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const pattern = (await readSetting(tx, scope, 'numbering.employee_pattern')).value;
        const employeeNo = await this.numbering.previewPattern(
          tx,
          EMPLOYEE_SERIES_KEY,
          pattern,
          new Date(),
        );
        return { employeeNo, pattern };
      },
      READ_ONLY,
    );
  }

  // For other units and lanes (ledger api.md 4d): the caller opens the transaction.

  /** The live (not exited) record of a login in the entity, or null. */
  async employeeForUser(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<EmployeeRef | null> {
    const [row] = await tx
      .select()
      .from(employees)
      .where(
        scoped(scope).where(
          employees,
          and(eq(employees.userId, userId), ne(employees.status, 'exited')),
        ),
      )
      .limit(1);
    return row ? this.toRef(row) : null;
  }

  /** As employeeForUser; 409 `no_employee_record` when there is none. */
  async requireEmployeeForUser(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
  ): Promise<EmployeeRef> {
    const ref = await this.employeeForUser(tx, scope, userId);
    if (ref === null)
      throw new ConflictException({
        code: 'no_employee_record',
        message: 'There is no employee record for this person in this company',
      });
    return ref;
  }

  /** The record by id; 404 when it is not in the entity. */
  async getEmployeeRef(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<EmployeeRef> {
    const row = await this.findRow(tx, scope, employeeId, false);
    if (row === null) throw employeeNotFound();
    return this.toRef(row);
  }

  /** `SELECT ... FOR UPDATE` on the record (404 when missing): the per-employee mutex of the bank-account writes. */
  async lockEmployee(tx: DbTransaction, scope: TxScope, employeeId: string): Promise<void> {
    const row = await this.findRow(tx, scope, employeeId, true);
    if (row === null) throw employeeNotFound();
  }

  // For this unit's controllers and the other two services.

  async findRow(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    lock: boolean,
  ): Promise<EmployeeRow | null> {
    const query = tx
      .select()
      .from(employees)
      .where(scoped(scope).where(employees, eq(employees.id, employeeId)));
    const [row] = lock ? await query.for('update') : await query;
    return row ?? null;
  }

  /** The DTO with only the field groups the caller may read (absent, not null). */
  async toDto(tx: DbTransaction, principal: Principal, row: EmployeeRow): Promise<EmployeeDto> {
    return (await this.buildDto(tx, principal, row)).dto;
  }

  private async buildDto(
    tx: DbTransaction,
    principal: Principal,
    row: EmployeeRow,
  ): Promise<{ dto: EmployeeDto; status: EmployeeRow['status']; canRead: boolean }> {
    const scope = { tenantId: row.tenantId, organizationId: row.organizationId };
    const today = kathmanduDateString(new Date());
    const s = (await this.structure.summariesFor(tx, scope, [row.id], today, principal)).get(
      row.id,
    );
    let access = await this.departmentOf(tx, row);

    const initialRef = await employeeReadRef(tx, scope, row);
    const initialCanRead = can(principal, 'employee.read', initialRef).allowed;
    const initialCanIds = can(principal, 'employee.identifier.read', initialRef).allowed;

    let loginActive = initialCanRead ? await this.loginActiveOf(tx, row) : undefined;
    const identifierRows = initialCanIds
      ? await tx
          .select({
            kind: employeeIdentifiers.kind,
            last4: employeeIdentifiers.last4,
            purgedAt: employeeIdentifiers.purgedAt,
            updatedAt: employeeIdentifiers.updatedAt,
          })
          .from(employeeIdentifiers)
          .where(
            scoped(scope).where(employeeIdentifiers, eq(employeeIdentifiers.employeeId, row.id)),
          )
          .orderBy(asc(employeeIdentifiers.kind))
      : undefined;

    // Revalidate the row and its reach after all supplementary reads so concurrent revocation under
    // READ COMMITTED cannot leak protected fields or stale status.
    const currentRow = await this.findRow(tx, scope, row.id, false);
    if (currentRow === null) throw employeeNotFound();
    if (currentRow.userId !== row.userId) {
      access = await this.departmentOf(tx, currentRow);
      if (initialCanRead) loginActive = await this.loginActiveOf(tx, currentRow);
    }
    const ref =
      initialCanRead || initialCanIds || currentRow.userId !== row.userId
        ? await employeeReadRef(tx, scope, currentRow)
        : initialRef;
    const canRead = can(principal, 'employee.read', ref).allowed;
    const canPersonal = can(principal, 'employee.personal.read', ref).allowed;
    const canIds = can(principal, 'employee.identifier.read', ref).allowed;

    const dto: EmployeeDto = {
      id: currentRow.id,
      displayName: displayNameOf(currentRow),
      legalName: currentRow.legalName,
      preferredName: currentRow.preferredName,
      // The department shown on People screens is the primary position's, else the access department.
      positionTitle: s?.positionTitle ?? null,
      departmentId: s?.positionDepartmentId ?? access.departmentId,
      departmentName: s?.positionDepartmentName ?? access.departmentName,
      manager: s?.manager ?? null,
    };
    if (canRead) {
      const [pendingInvite] = await tx
        .select({ id: userInviteRequests.id })
        .from(userInviteRequests)
        .where(
          and(
            eq(userInviteRequests.tenantId, row.tenantId),
            eq(userInviteRequests.employeeId, currentRow.id),
            eq(userInviteRequests.status, 'pending_approval'),
          ),
        )
        .limit(1);
      Object.assign(dto, {
        employeeNo: currentRow.employeeNo,
        userId: currentRow.userId,
        workEmail: currentRow.workEmail,
        workPhone: currentRow.workPhone,
        employmentType: currentRow.employmentType,
        status: currentRow.status,
        joinDate: currentRow.joinDate,
        probationEndDate: currentRow.probationEndDate,
        confirmedOn: currentRow.confirmedOn,
        exitDate: currentRow.exitDate,
        exitReason: currentRow.exitReason,
        suspendReason: currentRow.suspendReason,
        recordComplete: currentRow.recordComplete,
        previousEmployeeId: currentRow.previousEmployeeId,
        loginActive: loginActive ?? null,
        ...(pendingInvite === undefined ? {} : { pendingInviteRequestId: pendingInvite.id }),
        departmentMismatch:
          currentRow.userId !== null &&
          s?.positionDepartmentId != null &&
          s.positionDepartmentId !== access.departmentId,
        version: currentRow.version,
        updatedAt: currentRow.updatedAt.toISOString(),
      } satisfies Partial<EmployeeDto>);
    }
    if (canPersonal) {
      Object.assign(dto, {
        gender: currentRow.gender,
        dateOfBirth: currentRow.dateOfBirth,
        personalEmail: currentRow.personalEmail,
        personalPhone: currentRow.personalPhone,
        currentAddress: parsedOrNull(EmployeeAddressSchema, currentRow.currentAddress),
        permanentAddress: parsedOrNull(EmployeeAddressSchema, currentRow.permanentAddress),
        emergencyContact: parsedOrNull(EmergencyContactSchema, currentRow.emergencyContact),
        personalPurgedAt: currentRow.personalPurgedAt?.toISOString() ?? null,
      } satisfies Partial<EmployeeDto>);
    }
    if (canIds && identifierRows !== undefined) {
      dto.identifiers = identifierRows.map((r) => ({
        kind: r.kind,
        last4: r.last4,
        purged: r.purgedAt !== null,
        updatedAt: r.updatedAt.toISOString(),
      }));
    }
    return { dto, status: currentRow.status, canRead };
  }

  // Routes.

  private listFilter(
    tx: DbTransaction,
    principal: Principal,
    query: ListEmployeesQuery,
    today: string,
  ): SQL | undefined {
    const conditions: (SQL | undefined)[] = [];
    // A manager with `own` (and `department`) also reaches today's direct reports, whatever their status (H04).
    // The same reach guards the employee-number and completeness filters and the total, so neither is a search
    // oracle for a record the caller cannot read.
    const readable = scopeWhereFor(principal, employees, 'employee.read');
    conditions.push(or(eq(employees.status, 'active'), readable));

    if (query.q !== undefined) {
      const p = `%${escapeLike(query.q)}%`;
      conditions.push(
        or(
          ilike(employees.legalName, p),
          ilike(employees.preferredName, p),
          and(readable, ilike(employees.employeeNo, p)),
        ),
      );
    }
    if (query.status !== undefined && query.status.length > 0)
      conditions.push(inArray(employees.status, query.status));
    if (query.departmentId !== undefined)
      conditions.push(
        exists(
          tx
            .select({ one: sql`1` })
            .from(userEntities)
            .where(
              and(
                eq(userEntities.tenantId, employees.tenantId),
                eq(userEntities.organizationId, employees.organizationId),
                eq(userEntities.userId, employees.userId),
                eq(userEntities.departmentId, query.departmentId),
              ),
            ),
        ),
      );
    if (query.positionId !== undefined) {
      const a = employeePositionAssignments;
      conditions.push(
        exists(
          tx
            .select({ one: sql`1` })
            .from(a)
            .where(
              and(
                eq(a.tenantId, employees.tenantId),
                eq(a.organizationId, employees.organizationId),
                eq(a.employeeId, employees.id),
                eq(a.positionId, query.positionId),
                lte(a.effectiveFrom, today),
                or(isNull(a.effectiveTo), gte(a.effectiveTo, today)),
              ),
            ),
        ),
      );
    }
    if (query.managerEmployeeId !== undefined) {
      const m = employeeManagerAssignments;
      conditions.push(
        exists(
          tx
            .select({ one: sql`1` })
            .from(m)
            .where(
              and(
                eq(m.tenantId, employees.tenantId),
                eq(m.organizationId, employees.organizationId),
                eq(m.employeeId, employees.id),
                eq(m.kind, 'functional'),
                eq(m.managerEmployeeId, query.managerEmployeeId),
                lte(m.effectiveFrom, today),
                or(isNull(m.effectiveTo), gte(m.effectiveTo, today)),
              ),
            ),
        ),
      );
    }
    if (query.incomplete === 'true')
      conditions.push(and(readable, eq(employees.recordComplete, false)));

    return and(...conditions);
  }

  async list(query: ListEmployeesQuery): Promise<{ items: EmployeeListItemDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    const today = kathmanduDateString(new Date());

    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const filter = this.listFilter(tx, principal, query, today);
        const readPage = async () => {
          const counted = tx.$with('counted').as(
            tx
              .select({ total: count().as('total') })
              .from(employees)
              .where(scoped(scope).where(employees, filter)),
          );
          const pageRows = tx.$with('page_rows').as(
            tx
              .select({
                ...getTableColumns(employees),
                canRead: sql<boolean>`${scopeWhereFor(principal, employees, 'employee.read')}`
                  .mapWith(Boolean)
                  .as('can_read'),
              })
              .from(employees)
              .where(scoped(scope).where(employees, filter))
              .orderBy(asc(employees.legalName), asc(employees.id))
              .limit(query.limit)
              .offset(query.offset),
          );
          const rows = await tx
            .with(counted, pageRows)
            .select({ total: counted.total, row: pageRows._.selectedFields })
            .from(counted)
            .leftJoin(pageRows, sql`true`);
          return {
            total: rows[0]?.total ?? 0,
            rows: rows.flatMap(({ row }) => (row === null ? [] : [row])),
          };
        };

        let page = await readPage();
        if (page.rows.length === 0) return { items: [], total: page.total };

        const summaries = new Map<string, EmployeeStructureSummary>();
        const accessByUserId = new Map<
          string,
          { departmentId: string | null; departmentName: string | null }
        >();
        const loadedAccessUserIds = new Set<string>();
        const loadSupplementary = async (targetRows: readonly EmployeeRow[]) => {
          const missingSummaryIds = targetRows.filter((r) => !summaries.has(r.id)).map((r) => r.id);
          if (missingSummaryIds.length > 0) {
            const extraSummaries = await this.structure.summariesFor(
              tx,
              scope,
              missingSummaryIds,
              today,
              principal,
            );
            for (const [id, summary] of extraSummaries) summaries.set(id, summary);
          }
          const missingAccessRows = targetRows.filter(
            (r) => r.userId !== null && !loadedAccessUserIds.has(r.userId),
          );
          if (missingAccessRows.length > 0) {
            const extraAccess = await this.departmentsOf(tx, scope, missingAccessRows);
            for (const r of missingAccessRows) {
              if (r.userId !== null) loadedAccessUserIds.add(r.userId);
            }
            for (const [userId, dept] of extraAccess) accessByUserId.set(userId, dept);
          }
        };

        let settled = false;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await loadSupplementary(page.rows);

          // Re-read count and page rows after supplementary queries so concurrent revocation
          // cannot emit non-active rows or leak protected filter/count matches.
          page = await readPage();
          if (page.rows.length === 0) return { items: [], total: page.total };

          const needsSupplementary =
            page.rows.some((r) => !summaries.has(r.id)) ||
            page.rows.some((r) => r.userId !== null && !loadedAccessUserIds.has(r.userId));
          if (needsSupplementary) {
            if (attempt < 2) continue;
            return { items: [], total: 0 };
          }

          settled = true;
          break;
        }
        if (!settled) return { items: [], total: 0 };

        const items: EmployeeListItemDto[] = [];
        for (const row of page.rows) {
          const s = summaries.get(row.id);
          const access =
            row.userId === null
              ? { departmentId: null, departmentName: null }
              : (accessByUserId.get(row.userId) ?? { departmentId: null, departmentName: null });
          const item: EmployeeListItemDto = {
            id: row.id,
            displayName: displayNameOf(row),
            positionTitle: s?.positionTitle ?? null,
            departmentId: s?.positionDepartmentId ?? access.departmentId,
            departmentName: s?.positionDepartmentName ?? access.departmentName,
            manager: s?.manager ?? null,
          };
          if (row.canRead)
            Object.assign(item, {
              status: row.status,
              employeeNo: row.employeeNo,
              userId: row.userId,
              recordComplete: row.recordComplete,
            } satisfies Partial<EmployeeListItemDto>);
          items.push(item);
        }
        return { items, total: page.total };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const row = await this.findRow(tx, scope, id, false);
        if (row === null) throw employeeNotFound();
        // A directory reader sees active people only.
        if (
          !can(principal, 'employee.read', await employeeReadRef(tx, scope, row)).allowed &&
          row.status !== 'active'
        )
          throw employeeNotFound();
        const { dto, status, canRead } = await this.buildDto(tx, principal, row);
        if (status !== 'active' && !canRead) throw employeeNotFound();
        return dto;
      },
      READ_ONLY,
    );
  }

  /**
   * The replay stores only the new id; the DTO is built after withIdempotency from a fresh read under the caller's
   * current grants, on the first call and on a replay alike (review outcome 1).
   */
  async create(body: CreateEmployeeBody, idempotencyKey: string): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return mapUniqueViolation(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'employee.create',
            key: idempotencyKey,
            body: { body, organizationId: scope.organizationId },
          },
          async () => {
            const userId = body.userId ?? null;
            if (userId !== null) await this.assertLinkable(tx, scope, userId, null);
            const at = new Date();
            const pattern = (await readSetting(tx, scope, 'numbering.employee_pattern')).value;
            const providedNo = body.employeeNo?.trim() ?? '';
            let employeeNo: string;
            if (providedNo === '') {
              employeeNo = (await this.numbering.issuePattern(tx, EMPLOYEE_SERIES_KEY, pattern, at))
                .number;
            } else {
              employeeNo = providedNo;
              const fy = numberPatternUsesFiscalYear(pattern) ? fiscalYearOf(at) : undefined;
              const seq = matchNumberPattern(pattern, employeeNo, fy);
              if (seq !== null) {
                await this.numbering.advancePatternFloor(tx, EMPLOYEE_SERIES_KEY, pattern, at, seq);
              }
            }
            const [row] = await tx
              .insert(employees)
              .values({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                employeeNo,
                legalName: body.legalName,
                preferredName: body.preferredName ?? null,
                workEmail: body.workEmail ?? null,
                workPhone: body.workPhone ?? null,
                employmentType: body.employmentType,
                joinDate: body.joinDate ?? null,
                probationEndDate: body.probationEndDate ?? null,
                gender: body.gender ?? null,
                userId,
                status: 'onboarding',
                recordComplete: false,
                createdBy: actor.id,
              })
              .returning({ id: employees.id });
            const id = row!.id;
            if (userId !== null)
              await this.audit.record(tx, {
                action: 'employee.user.linked',
                entityType: 'employees',
                entityId: id,
                meta: { userId },
              });
            return { status: 201, response: { id } };
          },
        );
        return await this.dtoById(tx, scope, principal, done.response.id);
      }),
    );
  }

  async update(id: string, body: UpdateEmployeeBody): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return mapUniqueViolation(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const row = await this.findRow(tx, scope, id, false);
        if (row === null) throw employeeNotFound();
        const updated = await updateVersioned(tx, employees, id, body.expectedVersion, {
          ...sentKeys(body.employee),
          updatedAt: new Date(),
        });
        return await this.toDto(tx, principal, updated);
      }),
    );
  }

  async updatePersonal(id: string, body: UpdateEmployeePersonalBody): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.findRow(tx, scope, id, false);
      if (row === null) throw employeeNotFound();
      if (!can(principal, 'employee.personal.write', employeeResource(row)).allowed)
        throw employeeNotFound();
      const updated = await updateVersioned(tx, employees, id, body.expectedVersion, {
        ...sentKeys(body.personal),
        updatedAt: new Date(),
      });
      return await this.toDto(tx, principal, updated);
    });
  }

  activate(id: string, body: EmployeeStatusMoveBody): Promise<EmployeeDto> {
    return this.statusMove(id, body.expectedVersion, 'activate', (row) => {
      if (row.joinDate === null)
        throw new ConflictException({
          code: 'join_date_required',
          message: 'Set the join date before activating this employee',
        });
      return { status: 'active' };
    });
  }

  suspend(id: string, body: EmployeeStatusMoveBody): Promise<EmployeeDto> {
    const reason = body.reason;
    if (reason === undefined)
      throw new BadRequestException({
        code: 'bad_request',
        message: 'A reason is required to suspend an employee',
      });
    return this.statusMove(id, body.expectedVersion, 'suspend', () => ({
      status: 'suspended',
      suspendReason: reason,
    }));
  }

  resume(id: string, body: EmployeeStatusMoveBody): Promise<EmployeeDto> {
    return this.statusMove(id, body.expectedVersion, 'resume', () => ({
      status: 'active',
      suspendReason: null,
    }));
  }

  /** An exit dated before today (Kathmandu) exits at once; a later one waits for the daily job. The login is untouched. */
  recordExit(id: string, body: RecordEmployeeExitBody): Promise<EmployeeDto> {
    return this.statusMove(id, body.expectedVersion, 'exit', () => ({
      exitDate: body.exitDate,
      exitReason: body.exitReason,
      ...(statusAfterExit(body.exitDate, kathmanduDateString(new Date())) === 'exited'
        ? { status: 'exited' as const }
        : {}),
    }));
  }

  /** A new onboarding record copying the old one's names and contacts; the old row is not changed. */
  async rehire(id: string, body: RehireEmployeeBody, idempotencyKey: string): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return mapUniqueViolation(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          {
            command: 'employee.rehire',
            key: idempotencyKey,
            body: { id, body, organizationId: scope.organizationId },
          },
          async () => {
            const old = await this.findRow(tx, scope, id, true);
            if (old === null) throw employeeNotFound();
            assertStatusMove('rehire', old.status);
            const [successor] = await tx
              .select({ id: employees.id })
              .from(employees)
              .where(scoped(scope).where(employees, eq(employees.previousEmployeeId, id)))
              .limit(1);
            if (successor !== undefined)
              throw new ConflictException({
                code: 'employee_status_invalid',
                message: `This employee cannot be moved from ${old.status} that way`,
              });
            const userId = body.linkUser ? old.userId : null;
            if (userId !== null) await this.assertLinkable(tx, scope, userId, null);
            const [row] = await tx
              .insert(employees)
              .values({
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                employeeNo: body.employeeNo,
                joinDate: body.joinDate,
                employmentType: body.employmentType,
                userId,
                legalName: old.legalName,
                preferredName: old.preferredName,
                workEmail: old.workEmail,
                workPhone: old.workPhone,
                gender: old.gender,
                previousEmployeeId: old.id,
                status: 'onboarding',
                recordComplete: false,
                createdBy: actor.id,
              })
              .returning({ id: employees.id });
            const newId = row!.id;
            await this.audit.record(tx, {
              action: 'employee.rehired',
              entityType: 'employees',
              entityId: newId,
              meta: { previousEmployeeId: old.id },
            });
            if (userId !== null)
              await this.audit.record(tx, {
                action: 'employee.user.linked',
                entityType: 'employees',
                entityId: newId,
                meta: { userId },
              });
            return { status: 201, response: { id: newId } };
          },
        );
        return await this.dtoById(tx, scope, principal, done.response.id);
      }),
    );
  }

  async linkUser(id: string, body: LinkEmployeeUserBody): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return mapUniqueViolation(() =>
      withTx(this.db, scope, actor, async (tx) => {
        const row = await this.findRow(tx, scope, id, true);
        if (row === null) throw employeeNotFound();
        if (row.status === 'exited')
          throw new ConflictException({
            code: 'employee_status_invalid',
            message: `This employee cannot be moved from ${row.status} that way`,
          });
        if (row.userId === body.userId) return await this.toDto(tx, principal, row);
        if (row.userId !== null)
          throw new ConflictException({
            code: 'user_already_linked',
            message: 'This employee already has a login; unlink it first',
          });
        await this.assertLinkable(tx, scope, body.userId, id);
        const updated = await updateVersioned(tx, employees, id, body.expectedVersion, {
          userId: body.userId,
          updatedAt: new Date(),
        });
        await this.audit.record(tx, {
          action: 'employee.user.linked',
          entityType: 'employees',
          entityId: id,
          meta: { userId: body.userId },
        });
        return await this.toDto(tx, principal, updated);
      }),
    );
  }

  async unlinkUser(id: string, expectedVersion: number): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.findRow(tx, scope, id, true);
      if (row === null) throw employeeNotFound();
      if (row.userId === null) return await this.toDto(tx, principal, row);
      const updated = await updateVersioned(tx, employees, id, expectedVersion, {
        userId: null,
        updatedAt: new Date(),
      });
      await this.audit.record(tx, {
        action: 'employee.user.unlinked',
        entityType: 'employees',
        entityId: id,
        meta: { userId: row.userId },
      });
      return await this.toDto(tx, principal, updated);
    });
  }

  /**
   * A status move: lock the row, check the move may start from its status, then write with the client's version.
   * The lock makes the check and the write atomic; the version gives the stale-edit 409. The row trigger audits it.
   */
  private statusMove(
    id: string,
    expectedVersion: number,
    move: EmployeeStatusMove,
    change: (row: EmployeeRow) => Partial<typeof employees.$inferInsert>,
  ): Promise<EmployeeDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const row = await this.findRow(tx, scope, id, true);
      if (row === null) throw employeeNotFound();
      assertStatusMove(move, row.status);
      const updated = await updateVersioned(tx, employees, id, expectedVersion, {
        ...change(row),
        updatedAt: new Date(),
      });
      return await this.toDto(tx, principal, updated);
    });
  }

  /** The fresh DTO of a row the transaction just wrote (404 when it is gone). */
  private async dtoById(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
  ): Promise<EmployeeDto> {
    const row = await this.findRow(tx, scope, id, false);
    if (row === null) throw employeeNotFound();
    return await this.toDto(tx, principal, row);
  }

  /**
   * 409 `user_not_staff_of_entity` unless the login is a visible staff member of the acting entity; 409
   * `user_already_linked` when it is the login of another live record. The unique index decides a race.
   */
  private async assertLinkable(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    employeeId: string | null,
  ): Promise<void> {
    const [membership] = await tx
      .select({ kind: idpOrgs.kind, hiddenReason: users.hiddenReason })
      .from(userEntities)
      .innerJoin(
        users,
        and(eq(users.tenantId, userEntities.tenantId), eq(users.id, userEntities.userId)),
      )
      .innerJoin(idpOrgs, and(eq(idpOrgs.tenantId, users.tenantId), eq(idpOrgs.id, users.idpOrgId)))
      .where(
        and(
          eq(userEntities.tenantId, scope.tenantId),
          eq(userEntities.organizationId, scope.organizationId),
          eq(userEntities.userId, userId),
        ),
      );
    if (membership === undefined || membership.kind !== 'staff' || membership.hiddenReason !== null)
      throw new ConflictException({
        code: 'user_not_staff_of_entity',
        message: 'This login is not a staff member of this company',
      });
    const live = await this.employeeForUser(tx, scope, userId);
    if (live !== null && live.id !== employeeId)
      throw new ConflictException({ code: 'user_already_linked', message: ALREADY_LINKED });
  }

  private toRef(row: EmployeeRow): EmployeeRef {
    return {
      id: row.id,
      userId: row.userId,
      employeeNo: row.employeeNo,
      displayName: displayNameOf(row),
      status: row.status,
      employmentType: row.employmentType,
      gender: row.gender,
      joinDate: row.joinDate,
      exitDate: row.exitDate,
    };
  }

  /** The department of the record's login in its entity (left-joined for the name); both null with no login. */
  private async departmentOf(
    tx: DbTransaction,
    row: EmployeeRow,
  ): Promise<{ departmentId: string | null; departmentName: string | null }> {
    if (row.userId === null) return { departmentId: null, departmentName: null };
    const map = await this.departmentsOf(
      tx,
      { tenantId: row.tenantId, organizationId: row.organizationId },
      [row],
    );
    return map.get(row.userId) ?? { departmentId: null, departmentName: null };
  }

  private async departmentsOf(
    tx: DbTransaction,
    scope: TxScope,
    rows: readonly EmployeeRow[],
  ): Promise<Map<string, { departmentId: string | null; departmentName: string | null }>> {
    const out = new Map<string, { departmentId: string | null; departmentName: string | null }>();
    const userIds = [...new Set(rows.flatMap((r) => (r.userId === null ? [] : [r.userId])))];
    if (userIds.length === 0) return out;
    const memberships = await tx
      .select({
        userId: userEntities.userId,
        departmentId: userEntities.departmentId,
        departmentName: departments.name,
      })
      .from(userEntities)
      .leftJoin(
        departments,
        and(
          eq(departments.tenantId, userEntities.tenantId),
          eq(departments.organizationId, userEntities.organizationId),
          eq(departments.id, userEntities.departmentId),
        ),
      )
      .where(
        and(
          eq(userEntities.tenantId, scope.tenantId),
          eq(userEntities.organizationId, scope.organizationId),
          inArray(userEntities.userId, userIds),
        ),
      );
    for (const membership of memberships) {
      out.set(membership.userId, {
        departmentId: membership.departmentId ?? null,
        departmentName: membership.departmentName ?? null,
      });
    }
    return out;
  }

  /** Whether the record's login is active; null with no login. */
  private async loginActiveOf(tx: DbTransaction, row: EmployeeRow): Promise<boolean | null> {
    if (row.userId === null) return null;
    const [user] = await tx
      .select({ status: users.status })
      .from(users)
      .where(and(eq(users.tenantId, row.tenantId), eq(users.id, row.userId)));
    return user ? user.status === 'active' : null;
  }
}
