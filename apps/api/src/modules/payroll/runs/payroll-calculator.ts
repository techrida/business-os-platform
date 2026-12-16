// Calculates one payroll run from People's locked input register, the salaries in force and the payroll settings
// (P7 unit F30). Loads data and stores results; the component calculation itself is F28's pure calculateComponents.
import { randomUUID } from 'node:crypto';

import { PAYROLL_INPUT_LINE_KINDS, type PayrollComponentKind } from '@bos/contracts';
import {
  employeeBankAccounts,
  employeeSalaries,
  fiscalPeriods,
  glBooks,
  payrollComponentVersions,
  payrollComponents,
  payrollExceptions,
  payrollRuns,
  payrollTables,
  payslipLines,
  payslips,
  scoped,
} from '@bos/db';
import { moneyToString, parseMoney } from '@bos/money-rules';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';

import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import { calculateComponents, type CalcComponent, type CalcTable } from '../formula/evaluator';
import { PayrollInputsPort } from '../../payroll-inputs/payroll-inputs.port';
import { configHash, EMPTY_TOTALS, runTotals } from './payroll-runs.rules';

export type PayrollRunRow = typeof payrollRuns.$inferSelect;
export type FiscalPeriodRow = typeof fiscalPeriods.$inferSelect;

interface SalaryInForce {
  salaryId: string;
  structureId: string;
  amounts: { componentId: string; amount: string }[];
}

interface InForce {
  components: CalcComponent[];
  tables: CalcTable[];
  versionIds: string[];
  tableIds: string[];
  usesExample: boolean;
}

const BATCH = 500;

async function insertBatched<T>(
  rows: readonly T[],
  insert: (batch: T[]) => Promise<unknown>,
): Promise<void> {
  for (let index = 0; index < rows.length; index += BATCH) {
    await insert(rows.slice(index, index + BATCH));
  }
}

@Injectable()
export class PayrollCalculator {
  constructor(private readonly inputs: PayrollInputsPort) {}

  async calculate(
    tx: DbTransaction,
    scope: TxScope,
    runId: string,
  ): Promise<'calculated' | 'skipped'> {
    const [run] = await tx
      .select()
      .from(payrollRuns)
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, runId)))
      .for('update');
    if (run === undefined || (run.status !== 'draft' && run.status !== 'calculated')) {
      return 'skipped';
    }
    const period = await this.loadPeriod(tx, scope, run.fiscalPeriodId);
    const register = await this.inputs.getLockedRegister(
      tx,
      scope,
      period.startDate,
      period.endDate,
    );

    // A recalculation replaces the run's payslips, lines and exceptions.
    const existing = await tx
      .select({ id: payslips.id })
      .from(payslips)
      .where(scoped(scope).where(payslips, eq(payslips.runId, run.id)));
    if (existing.length > 0) {
      await tx.delete(payslipLines).where(
        scoped(scope).where(
          payslipLines,
          inArray(
            payslipLines.payslipId,
            existing.map((row) => row.id),
          ),
        ),
      );
    }
    await tx.delete(payslips).where(scoped(scope).where(payslips, eq(payslips.runId, run.id)));
    await tx
      .delete(payrollExceptions)
      .where(scoped(scope).where(payrollExceptions, eq(payrollExceptions.runId, run.id)));

    const booksState = await this.booksState(tx, scope);
    const now = new Date();
    const isTrial = run.isTrial || booksState !== 'live';

    if (
      register === null ||
      register.id !== run.inputRegisterId ||
      register.versionNo !== run.inputRegisterVersion
    ) {
      await tx.insert(payrollExceptions).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        runId: run.id,
        employeeId: null,
        code: 'MISSING_INPUT',
        severity: 'blocks',
        detail: { reason: 'register_changed' },
      });
      await tx
        .update(payrollRuns)
        .set({
          status: 'calculated',
          totals: EMPTY_TOTALS,
          configHash: null,
          calculatedAt: now,
          isTrial,
          version: run.version + 1,
          updatedAt: now,
        })
        .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, run.id)));
      await this.audit(tx, 'payroll.run.calculated', run.id, { employees: '0', blockers: '1' });
      return 'calculated';
    }

    const asOf = period.endDate;
    const inForce = await this.loadInForce(tx, scope, asOf);
    const employeeIds = [...new Set(register.lines.map((line) => line.employeeId))].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const inputsByEmployee = new Map<string, Record<string, string>>();
    for (const employeeId of employeeIds) inputsByEmployee.set(employeeId, {});
    for (const line of register.lines) {
      const inputs = inputsByEmployee.get(line.employeeId);
      if (inputs === undefined) continue;
      const raw = line.quantity ?? line.amountNpr ?? '0';
      const current = inputs[line.kind] ?? '0';
      inputs[line.kind] = moneyToString(parseMoney(current).plus(parseMoney(raw)));
    }
    const salaries = await this.loadSalaries(tx, scope, employeeIds, asOf);
    const withBank = await this.bankAccountEmployees(tx, scope, employeeIds);

    type PayslipInsert = typeof payslips.$inferInsert;
    type LineInsert = typeof payslipLines.$inferInsert;
    type ExceptionInsert = typeof payrollExceptions.$inferInsert;
    const payslipRows: PayslipInsert[] = [];
    const lineRows: LineInsert[] = [];
    const exceptionRows: ExceptionInsert[] = [];
    const totalsPayslips: { gross: string; deductions: string; net: string }[] = [];
    const totalsLines: { kind: PayrollComponentKind; amount: string }[] = [];
    const versionOf = new Map(
      inForce.components.map((component) => [component.id, component.version.id]),
    );

    const addException = (
      employeeId: string | null,
      code: (typeof payrollExceptions.$inferSelect)['code'],
      severity: 'blocks' | 'warns',
      detail: Record<string, string> = {},
    ): void => {
      exceptionRows.push({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        runId: run.id,
        employeeId,
        code,
        severity,
        detail,
      });
    };

    for (const employeeId of employeeIds) {
      const salary = salaries.get(employeeId);
      if (salary === undefined) {
        addException(employeeId, 'NO_SALARY', 'blocks');
        continue;
      }
      const amounts = new Map(
        salary.amounts.map((entry) => [entry.componentId, parseMoney(entry.amount)]),
      );
      let result: ReturnType<typeof calculateComponents>;
      try {
        result = calculateComponents({
          components: inForce.components,
          tables: inForce.tables,
          amounts,
          inputs: inputsByEmployee.get(employeeId) ?? {},
          dimension: {},
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const missing = (PAYROLL_INPUT_LINE_KINDS as readonly string[]).some((kind) =>
          message.includes(kind),
        );
        addException(employeeId, missing ? 'MISSING_INPUT' : 'FORMULA_ERROR', 'blocks', {
          message: message.slice(0, 200),
        });
        continue;
      }
      const negative = result.lines.find(
        (line) => line.amount.isNegative() && !line.amount.isZero(),
      );
      if (negative !== undefined) {
        addException(employeeId, 'FORMULA_ERROR', 'blocks', {
          componentCode: negative.code,
          reason: 'negative',
        });
        continue;
      }
      const payslipId = randomUUID();
      const gross = moneyToString(result.gross);
      const deductions = moneyToString(result.deductions);
      const net = moneyToString(result.net);
      payslipRows.push({
        id: payslipId,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        runId: run.id,
        employeeId,
        gross,
        deductions,
        net,
        status: 'draft',
      });
      totalsPayslips.push({ gross, deductions, net });
      for (const line of result.lines) {
        const amount = moneyToString(line.amount);
        const componentVersionId = versionOf.get(line.componentId);
        if (componentVersionId === undefined) {
          throw new Error(`payroll calculator: no version in force for ${line.code}`);
        }
        lineRows.push({
          id: randomUUID(),
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          payslipId,
          componentId: line.componentId,
          componentVersionId,
          inputs: line.inputs,
          amount,
        });
        totalsLines.push({ kind: line.kind, amount });
      }
      if (result.net.isNegative() && !result.net.isZero()) {
        addException(employeeId, 'NEGATIVE_NET', 'blocks');
      }
      if (!withBank.has(employeeId)) {
        addException(employeeId, 'NO_BANK_ACCOUNT', 'warns');
      }
    }
    if (inForce.usesExample) {
      addException(null, 'EXAMPLE_CONFIG', 'warns');
    }

    await insertBatched(payslipRows, (batch) => tx.insert(payslips).values(batch));
    await insertBatched(lineRows, (batch) => tx.insert(payslipLines).values(batch));
    await insertBatched(exceptionRows, (batch) => tx.insert(payrollExceptions).values(batch));

    const totals = runTotals(totalsPayslips, totalsLines);
    const hash = configHash({
      versionIds: inForce.versionIds,
      tableIds: inForce.tableIds,
      registerId: register.id,
      registerVersion: register.versionNo,
      salaryIds: [...salaries.values()].map((salary) => salary.salaryId),
    });
    await tx
      .update(payrollRuns)
      .set({
        status: 'calculated',
        totals,
        configHash: hash,
        calculatedAt: now,
        isTrial,
        version: run.version + 1,
        updatedAt: now,
      })
      .where(scoped(scope).where(payrollRuns, eq(payrollRuns.id, run.id)));
    const blockers = exceptionRows.filter((row) => row.severity === 'blocks').length;
    await this.audit(tx, 'payroll.run.calculated', run.id, {
      employees: String(payslipRows.length),
      blockers: String(blockers),
    });
    return 'calculated';
  }

  async hashNow(
    tx: DbTransaction,
    scope: TxScope,
    run: PayrollRunRow,
    period: FiscalPeriodRow,
  ): Promise<string> {
    const register = await this.inputs.getLockedRegister(
      tx,
      scope,
      period.startDate,
      period.endDate,
    );
    if (register === null) return '';
    const asOf = period.endDate;
    const inForce = await this.loadInForce(tx, scope, asOf);
    const employeeIds = [...new Set(register.lines.map((line) => line.employeeId))].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const salaries = await this.loadSalaries(tx, scope, employeeIds, asOf);
    return configHash({
      versionIds: inForce.versionIds,
      tableIds: inForce.tableIds,
      registerId: register.id,
      registerVersion: register.versionNo,
      salaryIds: [...salaries.values()].map((salary) => salary.salaryId),
    });
  }

  private async audit(
    tx: DbTransaction,
    action: string,
    runId: string,
    meta: Record<string, string>,
  ): Promise<void> {
    await tx.execute(
      sql`SELECT audit.record(${action}, 'payroll_runs', ${runId}, NULL, NULL, ${JSON.stringify(meta)}::jsonb)`,
    );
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
    if (period === undefined) throw new Error(`payroll calculator: period ${periodId} not found`);
    return period;
  }

  private async booksState(tx: DbTransaction, scope: TxScope): Promise<string> {
    const [books] = await tx
      .select({ state: glBooks.state })
      .from(glBooks)
      .where(scoped(scope).where(glBooks))
      .limit(1);
    return books?.state ?? 'setup';
  }

  private async loadInForce(tx: DbTransaction, scope: TxScope, asOf: string): Promise<InForce> {
    const active = await tx
      .select()
      .from(payrollComponents)
      .where(scoped(scope).where(payrollComponents, eq(payrollComponents.status, 'active')))
      .orderBy(asc(payrollComponents.sort), asc(sql`lower(${payrollComponents.code})`));
    const versions =
      active.length === 0
        ? []
        : await tx
            .select()
            .from(payrollComponentVersions)
            .where(
              scoped(scope).where(
                payrollComponentVersions,
                and(
                  inArray(
                    payrollComponentVersions.componentId,
                    active.map((component) => component.id),
                  ),
                  lte(payrollComponentVersions.effectiveFrom, asOf),
                  or(
                    isNull(payrollComponentVersions.effectiveTo),
                    gt(payrollComponentVersions.effectiveTo, asOf),
                  ),
                ),
              ),
            )
            .orderBy(desc(payrollComponentVersions.effectiveFrom));
    const versionOf = new Map<string, (typeof versions)[number]>();
    for (const version of versions) {
      if (!versionOf.has(version.componentId)) versionOf.set(version.componentId, version);
    }
    const components: CalcComponent[] = [];
    const versionIds: string[] = [];
    let usesExample = false;
    for (const component of active) {
      const version = versionOf.get(component.id);
      if (version === undefined) continue;
      versionIds.push(version.id);
      if (version.isExample) usesExample = true;
      components.push({
        id: component.id,
        code: component.code,
        kind: component.kind,
        calc: component.calc,
        version: {
          id: version.id,
          formula: version.formula,
          params: version.params,
          isExample: version.isExample,
        },
      });
    }
    const tableRows = await tx
      .select()
      .from(payrollTables)
      .where(
        scoped(scope).where(
          payrollTables,
          and(
            lte(payrollTables.effectiveFrom, asOf),
            or(isNull(payrollTables.effectiveTo), gt(payrollTables.effectiveTo, asOf)),
          ),
        ),
      )
      .orderBy(asc(payrollTables.key), asc(payrollTables.effectiveFrom));
    const tables: CalcTable[] = tableRows.map((table) => {
      if (table.isExample) usesExample = true;
      return {
        key: table.key,
        dimension: table.dimension,
        rows: table.rows,
        isExample: table.isExample,
      };
    });
    return {
      components,
      tables,
      versionIds,
      tableIds: tableRows.map((table) => table.id),
      usesExample,
    };
  }

  private async loadSalaries(
    tx: DbTransaction,
    scope: TxScope,
    employeeIds: readonly string[],
    asOf: string,
  ): Promise<Map<string, SalaryInForce>> {
    const result = new Map<string, SalaryInForce>();
    if (employeeIds.length === 0) return result;
    const rows = await tx
      .select()
      .from(employeeSalaries)
      .where(
        scoped(scope).where(
          employeeSalaries,
          and(
            inArray(employeeSalaries.employeeId, [...employeeIds]),
            inArray(employeeSalaries.status, ['active', 'superseded']),
            lte(employeeSalaries.effectiveFrom, asOf),
            or(isNull(employeeSalaries.effectiveTo), gt(employeeSalaries.effectiveTo, asOf)),
          ),
        ),
      )
      .orderBy(desc(employeeSalaries.effectiveFrom));
    for (const row of rows) {
      if (result.has(row.employeeId)) continue;
      result.set(row.employeeId, {
        salaryId: row.id,
        structureId: row.structureId,
        amounts: row.amounts,
      });
    }
    return result;
  }

  private async bankAccountEmployees(
    tx: DbTransaction,
    scope: TxScope,
    employeeIds: readonly string[],
  ): Promise<Set<string>> {
    if (employeeIds.length === 0) return new Set();
    const rows = await tx
      .select({ employeeId: employeeBankAccounts.employeeId })
      .from(employeeBankAccounts)
      .where(
        scoped(scope).where(
          employeeBankAccounts,
          and(
            inArray(employeeBankAccounts.employeeId, [...employeeIds]),
            eq(employeeBankAccounts.isPrimary, true),
            eq(employeeBankAccounts.status, 'active'),
          ),
        ),
      );
    return new Set(rows.map((row) => row.employeeId));
  }
}
