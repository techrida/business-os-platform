// Employee salaries (P7 unit F29): the list without amounts, one person's history, the change through approval,
// the approval decision and the salary in force on a day (for F30's runs).
import {
  EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE,
  type ChangeEmployeeSalaryBody,
  type EmployeeSalaryDto,
  type EmployeeSalaryHistoryDto,
  type PayrollEmployeeListQuery,
  type PayrollEmployeeRowDto,
} from '@bos/contracts';
import {
  employeeSalaries,
  employees,
  payrollComponents,
  salaryStructures,
  scoped,
  users,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, gt, ilike, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { escapeLike } from '../../../platform/list/search-page';
import { ApprovalsService } from '../../approvals/requests.service';
import { EmployeesService } from '../../employees/employees.service';
import { PayrollError } from '../config/payroll-components.service';
import { PayrollLockedCheck } from '../config/payroll-locked-check';
import {
  employeeSalaryDto,
  salaryAmountsIssue,
  salaryChangeSnapshot,
  salaryChangeTitle,
} from './employee-salaries.rules';
import { PayrollSalariesCaller } from './payroll-salaries.caller';

export interface EmployeeSalaryInForce {
  salaryId: string;
  structureId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  amounts: { componentId: string; amount: string }[];
}

/** Thrown inside the transaction so it rolls back (the salary row and the idempotency claim included). */
class NoEligibleApprover extends Error {}

/** The same rule as EmployeesService's displayNameOf: trimmed preferred name, else the legal name. */
function displayNameOf(preferredName: string | null, legalName: string): string {
  const preferred = preferredName?.trim();
  return preferred ? preferred : legalName;
}

@Injectable()
export class EmployeeSalariesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PayrollSalariesCaller,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly approvals: ApprovalsService,
    private readonly employeesService: EmployeesService,
    private readonly locked: PayrollLockedCheck,
  ) {}

  listEmployees(
    query: PayrollEmployeeListQuery,
  ): Promise<{ rows: PayrollEmployeeRowDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    this.authz.assert('payroll.salary.read');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const activeJoin = and(
          eq(employeeSalaries.tenantId, employees.tenantId),
          eq(employeeSalaries.organizationId, employees.organizationId),
          eq(employeeSalaries.employeeId, employees.id),
          eq(employeeSalaries.status, 'active'),
          isNull(employeeSalaries.effectiveTo),
        );
        const structureJoin = and(
          eq(salaryStructures.tenantId, employeeSalaries.tenantId),
          eq(salaryStructures.organizationId, employeeSalaries.organizationId),
          eq(salaryStructures.id, employeeSalaries.structureId),
        );
        const conditions: SQL[] = [];
        if (query.q !== undefined) {
          const pattern = `%${escapeLike(query.q)}%`;
          const match = or(
            ilike(employees.legalName, pattern),
            ilike(employees.preferredName, pattern),
            ilike(employees.employeeNo, pattern),
          );
          if (match !== undefined) conditions.push(match);
        }
        if (query.hasSalary === 'true') conditions.push(sql`${employeeSalaries.id} IS NOT NULL`);
        if (query.hasSalary === 'false') conditions.push(sql`${employeeSalaries.id} IS NULL`);
        const where = scoped(scope).where(
          employees,
          conditions.length === 0 ? undefined : and(...conditions),
        );
        const pendingChange = sql<boolean>`EXISTS (
          SELECT 1 FROM app.employee_salaries es
          WHERE es.tenant_id = ${employees.tenantId}
            AND es.organization_id = ${employees.organizationId}
            AND es.employee_id = ${employees.id}
            AND es.status = 'pending_approval'
        )`;
        const page = await tx
          .select({
            id: employees.id,
            legalName: employees.legalName,
            preferredName: employees.preferredName,
            employeeNo: employees.employeeNo,
            structureName: salaryStructures.name,
            effectiveFrom: employeeSalaries.effectiveFrom,
            pendingChange,
          })
          .from(employees)
          .leftJoin(employeeSalaries, activeJoin)
          .leftJoin(salaryStructures, structureJoin)
          .where(where)
          .orderBy(asc(employees.employeeNo))
          .limit(query.limit)
          .offset(query.offset);
        const [countRow] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(employees)
          .leftJoin(employeeSalaries, activeJoin)
          .where(where);
        const rows = page.map((row) => ({
          employeeId: row.id,
          employeeName: displayNameOf(row.preferredName, row.legalName),
          employeeCode: row.employeeNo,
          structureName: row.structureName ?? null,
          effectiveFrom: row.effectiveFrom ?? null,
          pendingChange: row.pendingChange,
        }));
        return { rows, total: Number(countRow?.n ?? 0) };
      },
      READ_ONLY,
    );
  }

  history(employeeId: string): Promise<EmployeeSalaryHistoryDto> {
    const { scope, actor } = this.caller.current();
    this.authz.assert('payroll.salary.read');
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const ref = await this.employeesService.getEmployeeRef(tx, scope, employeeId);
        const rows = await this.rowsOf(tx, scope, employeeId);
        const current =
          rows.find((row) => row.status === 'active' && row.effectiveTo === null) ?? null;
        const pending = rows.find((row) => row.status === 'pending_approval') ?? null;
        const history = rows.filter(
          (row) => row.id !== current?.id && row.id !== pending?.id,
        );
        return { employeeId, employeeName: ref.displayName, current, pending, history };
      },
      READ_ONLY,
    );
  }

  async change(
    employeeId: string,
    body: ChangeEmployeeSalaryBody,
    key: string,
  ): Promise<EmployeeSalaryDto> {
    const { scope, actor } = this.caller.current();
    this.authz.assert('payroll.salary.read');
    let result: { response: { id: string } };
    try {
      result = await withTx(this.db, scope, actor, async (tx) =>
        withIdempotency(
          tx,
          {
            command: 'payroll.salary.change',
            key,
            body: { employeeId, body, organizationId: scope.organizationId },
          },
          () => this.changeInTx(tx, scope, actor, employeeId, body),
        ),
      );
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new UnprocessableEntityException({
          code: 'NO_ELIGIBLE_APPROVER',
          message:
            'This salary change cannot be sent for approval: nobody else may approve it',
        });
      }
      throw error;
    }
    return withTx(
      this.db,
      scope,
      actor,
      (tx) => this.dto(tx, scope, result.response.id),
      READ_ONLY,
    );
  }

  private async changeInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    employeeId: string,
    body: ChangeEmployeeSalaryBody,
  ): Promise<{ status: number; response: { id: string } }> {
    const ref = await this.employeesService.getEmployeeRef(tx, scope, employeeId);
    if (ref.status === 'exited') {
      throw new ConflictException({
        code: 'invalid_transition',
        message: 'This person has left, so their salary cannot change',
      });
    }
    await this.employeesService.lockEmployee(tx, scope, employeeId);

    const t = employeeSalaries;
    const [waiting] = await tx
      .select({ id: t.id })
      .from(t)
      .where(
        scoped(scope).where(
          t,
          and(eq(t.employeeId, employeeId), eq(t.status, 'pending_approval')),
        ),
      )
      .limit(1);
    if (waiting !== undefined) {
      throw new PayrollError(
        'salary_change_pending',
        'A salary change for this person is already waiting for approval',
      );
    }

    const [structure] = await tx
      .select()
      .from(salaryStructures)
      .where(scoped(scope).where(salaryStructures, eq(salaryStructures.id, body.structureId)))
      .limit(1);
    if (structure === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Salary structure not found' });
    }
    if (structure.status === 'retired') {
      throw new PayrollError(
        'salary_amounts_invalid',
        'Choose a salary structure that is in use',
      );
    }

    const componentIds = [...new Set(body.amounts.map((line) => line.componentId))];
    const activeRows = await tx
      .select({ id: payrollComponents.id })
      .from(payrollComponents)
      .where(
        scoped(scope).where(
          payrollComponents,
          and(
            eq(payrollComponents.status, 'active'),
            inArray(payrollComponents.id, componentIds),
          ),
        ),
      );
    const activeIds = new Set(activeRows.map((row) => row.id));
    const issue = salaryAmountsIssue(
      body.amounts,
      structure.components.map((component) => component.componentId),
      activeIds,
    );
    if (issue !== null) {
      throw new PayrollError(
        'salary_amounts_invalid',
        issue.message,
        issue.componentId === undefined ? undefined : { componentId: issue.componentId },
      );
    }

    const [current] = await tx
      .select({ effectiveFrom: t.effectiveFrom })
      .from(t)
      .where(
        scoped(scope).where(
          t,
          and(
            eq(t.employeeId, employeeId),
            eq(t.status, 'active'),
            isNull(t.effectiveTo),
          ),
        ),
      )
      .limit(1);
    if (
      current !== undefined &&
      body.effectiveFrom <= current.effectiveFrom
    ) {
      throw new BadRequestException({
        code: 'bad_request',
        message: `The new salary must start after ${current.effectiveFrom}`,
      });
    }

    if (await this.locked.lockedFrom(tx, scope, body.effectiveFrom)) {
      throw new PayrollError(
        'salary_effective_in_locked_run',
        `A locked payroll run already covers ${body.effectiveFrom} or a later day`,
        { effectiveFrom: body.effectiveFrom },
      );
    }

    const [row] = await tx
      .insert(t)
      .values({
        ...scope,
        employeeId,
        effectiveFrom: body.effectiveFrom,
        structureId: body.structureId,
        amounts: body.amounts,
        requestedBy: actor.id,
      })
      .returning({ id: t.id });
    const approval = await this.approvals.submit(tx, {
      documentType: EMPLOYEE_SALARY_CHANGE_DOCUMENT_TYPE,
      documentId: row!.id,
      title: salaryChangeTitle(ref),
      snapshot: salaryChangeSnapshot(ref, body, structure.name),
      facts: {},
      requesterUserId: actor.id,
      submittedByUserId: actor.id,
      sodUserIds: [actor.id],
    });
    if (approval.status === 'blocked') throw new NoEligibleApprover();
    await tx
      .update(t)
      .set({ approvalRequestId: approval.requestId, updatedAt: new Date() })
      .where(scoped(scope).where(t, eq(t.id, row!.id)));
    await this.audit.record(tx, {
      action: 'payroll.salary.change_requested',
      entityType: 'employee_salaries',
      entityId: row!.id,
      after: {
        employeeId,
        effectiveFrom: body.effectiveFrom,
        structureId: body.structureId,
        approvalRequestId: approval.requestId,
      },
    });
    return { status: 202, response: { id: row!.id } };
  }

  async decide(
    tx: DbTransaction,
    salaryId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope } = await readTxContext(tx);
    const t = employeeSalaries;
    const [row] = await tx
      .select()
      .from(t)
      .where(scoped(scope).where(t, eq(t.id, salaryId)))
      .for('update');
    if (row === undefined) {
      throw new ConflictException({
        code: 'not_found',
        message: 'The salary change was not found',
      });
    }
    if (outcome === 'approved' && row.status === 'active') return;
    if (row.status !== 'pending_approval') {
      throw new ConflictException({
        code: 'invalid_transition',
        message: 'The salary change is not waiting for a decision',
      });
    }
    const now = new Date();
    if (outcome === 'approved') {
      await this.employeesService.lockEmployee(tx, scope, row.employeeId);
      if (await this.locked.lockedFrom(tx, scope, row.effectiveFrom)) {
        throw new PayrollError(
          'salary_effective_in_locked_run',
          `A locked payroll run already covers ${row.effectiveFrom} or a later day`,
          { effectiveFrom: row.effectiveFrom },
        );
      }
      const [current] = await tx
        .select()
        .from(t)
        .where(
          scoped(scope).where(
            t,
            and(
              eq(t.employeeId, row.employeeId),
              eq(t.status, 'active'),
              isNull(t.effectiveTo),
            ),
          ),
        )
        .for('update');
      if (current !== undefined) {
        if (current.effectiveFrom >= row.effectiveFrom) {
          throw new ConflictException({
            code: 'invalid_transition',
            message: 'A later salary is already in force; reject this change',
          });
        }
        await tx
          .update(t)
          .set({
            effectiveTo: row.effectiveFrom,
            status: 'superseded',
            version: current.version + 1,
            updatedAt: now,
          })
          .where(scoped(scope).where(t, eq(t.id, current.id)));
      }
      await tx
        .update(t)
        .set({ status: 'active', version: row.version + 1, updatedAt: now })
        .where(
          scoped(scope).where(
            t,
            and(eq(t.id, row.id), eq(t.status, 'pending_approval')),
          ),
        );
      await this.audit.record(tx, {
        action: 'payroll.salary.changed',
        entityType: 'employee_salaries',
        entityId: row.id,
        before: { status: 'pending_approval' },
        after: { status: 'active', effectiveFrom: row.effectiveFrom },
        meta: { supersededSalaryId: current?.id ?? null },
      });
    } else {
      await tx
        .update(t)
        .set({ status: 'rejected', version: row.version + 1, updatedAt: now })
        .where(
          scoped(scope).where(
            t,
            and(eq(t.id, row.id), eq(t.status, 'pending_approval')),
          ),
        );
      await this.audit.record(tx, {
        action: 'payroll.salary.change_rejected',
        entityType: 'employee_salaries',
        entityId: row.id,
        before: { status: 'pending_approval' },
        after: { status: 'rejected', outcome },
      });
    }
  }

  /** For F30: the salary in force for one person on one day, or null. Runs in the caller's transaction. */
  async salaryInForce(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
    onDay: string,
  ): Promise<EmployeeSalaryInForce | null> {
    const t = employeeSalaries;
    const [row] = await tx
      .select()
      .from(t)
      .where(
        scoped(scope).where(
          t,
          and(
            eq(t.employeeId, employeeId),
            inArray(t.status, ['active', 'superseded']),
            lte(t.effectiveFrom, onDay),
            or(isNull(t.effectiveTo), gt(t.effectiveTo, onDay)),
          ),
        ),
      )
      .orderBy(desc(t.effectiveFrom))
      .limit(1);
    if (row === undefined) return null;
    return {
      salaryId: row.id,
      structureId: row.structureId,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
      amounts: row.amounts,
    };
  }

  private async dto(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<EmployeeSalaryDto> {
    const [row] = await this.salarySelect(tx, scope)
      .where(scoped(scope).where(employeeSalaries, eq(employeeSalaries.id, id)))
      .limit(1);
    if (row === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Salary not found' });
    }
    return this.toDto(row);
  }

  private async rowsOf(
    tx: DbTransaction,
    scope: TxScope,
    employeeId: string,
  ): Promise<EmployeeSalaryDto[]> {
    const rows = await this.salarySelect(tx, scope)
      .where(
        scoped(scope).where(employeeSalaries, eq(employeeSalaries.employeeId, employeeId)),
      )
      .orderBy(desc(employeeSalaries.effectiveFrom), desc(employeeSalaries.createdAt));
    return rows.map((row) => this.toDto(row));
  }

  private salarySelect(tx: DbTransaction, _scope: TxScope) {
    return tx
      .select({
        salary: employeeSalaries,
        structureName: salaryStructures.name,
        requestedByName: sql<string>`coalesce(${users.displayName}, ${users.email}, 'Unknown person')`,
      })
      .from(employeeSalaries)
      .innerJoin(
        salaryStructures,
        and(
          eq(salaryStructures.tenantId, employeeSalaries.tenantId),
          eq(salaryStructures.organizationId, employeeSalaries.organizationId),
          eq(salaryStructures.id, employeeSalaries.structureId),
        ),
      )
      .leftJoin(
        users,
        and(
          eq(users.tenantId, employeeSalaries.tenantId),
          eq(users.id, employeeSalaries.requestedBy),
        ),
      );
  }

  private toDto(row: {
    salary: typeof employeeSalaries.$inferSelect;
    structureName: string;
    requestedByName: string;
  }): EmployeeSalaryDto {
    return employeeSalaryDto(row.salary, row.structureName, row.requestedByName);
  }
}
