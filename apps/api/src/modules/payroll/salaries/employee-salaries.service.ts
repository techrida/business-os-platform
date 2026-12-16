// Employee salaries (P7 unit F29): the list without amounts, one person's history, the change through approval,
// the approval decision and the salary in force on a day (for F30's runs).
import type {
  ChangeEmployeeSalaryBody,
  EmployeeSalaryDto,
  EmployeeSalaryHistoryDto,
  PayrollEmployeeListQuery,
  PayrollEmployeeRowDto,
} from '@bos/contracts';
import { employeeSalaries, employees, salaryStructures, scoped, users } from '@bos/db';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { escapeLike } from '../../../platform/list/search-page';
import { ApprovalsService } from '../../approvals/requests.service';
import { EmployeesService } from '../../employees/employees.service';
import { PayrollLockedCheck } from '../config/payroll-locked-check';
import { employeeSalaryDto } from './employee-salaries.rules';
import { PayrollSalariesCaller } from './payroll-salaries.caller';

export interface EmployeeSalaryInForce {
  salaryId: string;
  structureId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  amounts: { componentId: string; amount: string }[];
}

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

  change(
    _employeeId: string,
    _body: ChangeEmployeeSalaryBody,
    _key: string,
  ): Promise<EmployeeSalaryDto> {
    throw new Error('not implemented');
  }

  decide(
    _tx: DbTransaction,
    _salaryId: string,
    _outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    throw new Error('not implemented');
  }

  /** For F30: the salary in force for one person on one day, or null. Runs in the caller's transaction. */
  salaryInForce(
    _tx: DbTransaction,
    _scope: TxScope,
    _employeeId: string,
    _onDay: string,
  ): Promise<EmployeeSalaryInForce | null> {
    throw new Error('not implemented');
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
