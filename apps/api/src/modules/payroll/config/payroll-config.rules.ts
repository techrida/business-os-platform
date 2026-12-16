// Pure rules of payroll configuration (P7 F28): formula fit, cycles, band validation and DTO mapping.
import {
  PAYROLL_FORMULA_INPUTS,
  type PayrollComponentCalc,
  type PayrollComponentDto,
  type PayrollComponentKind,
  type PayrollComponentVersionDto,
  type PayrollTableBand,
  type PayrollTableDto,
} from '@bos/contracts';
import { payrollComponentVersions, payrollComponents, payrollTables } from '@bos/db';
import { Dec } from '@bos/locale';

import {
  FORMULA_FUNCTIONS,
  FormulaError,
  formulaNames,
  parseFormula,
  type FormulaNode,
} from '../formula/parser';
import { PayrollError } from './payroll-components.service';

export type PayrollComponentRow = typeof payrollComponents.$inferSelect;
export type PayrollComponentVersionRow = typeof payrollComponentVersions.$inferSelect;
export type PayrollTableRow = typeof payrollTables.$inferSelect;

export function versionDto(row: PayrollComponentVersionRow): PayrollComponentVersionDto {
  return {
    id: row.id,
    componentId: row.componentId,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    formula: row.formula,
    params: row.params,
    isExample: row.isExample,
    signoffId: row.signoffId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function componentDto(
  row: PayrollComponentRow,
  versions: readonly PayrollComponentVersionRow[],
  purposes: ReadonlySet<string>,
): PayrollComponentDto {
  const sorted = [...versions].sort((a, b) =>
    a.effectiveFrom === b.effectiveFrom ? 0 : a.effectiveFrom > b.effectiveFrom ? -1 : 1,
  );
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind: row.kind,
    calc: row.calc,
    tags: row.tags,
    sort: row.sort,
    status: row.status,
    retiredAt: row.retiredAt === null ? null : row.retiredAt.toISOString(),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    versions: sorted.map(versionDto),
    linked: linkedFor(row.kind, purposes),
  };
}

export function tableDto(row: PayrollTableRow): PayrollTableDto {
  return {
    id: row.id,
    key: row.key,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    dimension: row.dimension,
    rows: row.rows,
    isExample: row.isExample,
    signoffId: row.signoffId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** True when the links the kind posts to exist (names/finance/keys.md:282-286). */
export function linkedFor(kind: PayrollComponentKind, purposes: ReadonlySet<string>): boolean {
  if (kind === 'earning') return purposes.has('expense');
  if (kind === 'employer_contribution') {
    return purposes.has('expense') && purposes.has('liability');
  }
  if (kind === 'deduction') return purposes.has('liability');
  return true;
}

export interface FormulaFitArgs {
  code: string;
  calc: PayrollComponentCalc;
  formula: string | null | undefined;
  params: Readonly<Record<string, string>>;
  /** Active component codes of the entity, own code excluded. */
  knownCodes: ReadonlySet<string>;
  /** Distinct payroll_tables keys of the entity, any date. */
  tableKeys: ReadonlySet<string>;
}

const isInputName = (name: string): boolean =>
  (PAYROLL_FORMULA_INPUTS as readonly string[]).includes(name);
const isFunctionName = (name: string): boolean =>
  (FORMULA_FUNCTIONS as readonly string[]).includes(name);

export function assertFormulaFits(args: FormulaFitArgs): FormulaNode | null {
  const { code, calc, formula, params, knownCodes, tableKeys } = args;
  if (calc === 'fixed' || calc === 'input') {
    if (formula !== null && formula !== undefined && formula.trim() !== '') {
      throw new FormulaError(0, 'A fixed or input component has no formula');
    }
    if (Object.keys(params).length > 0) {
      throw new FormulaError(0, 'A fixed or input component has no parameters');
    }
    return null;
  }
  if (formula === null || formula === undefined || formula.trim() === '') {
    throw new FormulaError(0, 'Write a formula');
  }
  for (const key of Object.keys(params)) {
    if (isInputName(key) || isFunctionName(key)) {
      throw new FormulaError(0, `The parameter ${key} has the name of a payroll input or function`);
    }
  }
  const tree = parseFormula(formula);
  const { components, names, tables } = formulaNames(tree);
  for (const [used, pos] of [...components.entries()].sort((a, b) => a[1] - b[1])) {
    if (used === code) throw new FormulaError(pos, 'A component cannot use itself');
    if (!knownCodes.has(used)) throw new FormulaError(pos, `Unknown component ${used}`);
  }
  for (const [name, pos] of [...names.entries()].sort((a, b) => a[1] - b[1])) {
    if (!Object.hasOwn(params, name) && !isInputName(name)) {
      throw new FormulaError(
        pos,
        `Unknown name ${name}. Add it as a parameter or use a payroll input`,
      );
    }
  }
  for (const [key, pos] of [...tables.entries()].sort((a, b) => a[1] - b[1])) {
    if (!tableKeys.has(key)) {
      throw new FormulaError(pos, `No band table ${key}. Save the table first`);
    }
  }
  if (calc === 'table' && tables.size === 0) {
    throw new FormulaError(0, 'A table component uses band(...)');
  }
  return tree;
}

/** A path like ['A', 'B', 'A'] when the graph has a cycle, else null. */
export function findCycle(deps: ReadonlyMap<string, readonly string[]>): string[] | null {
  const UNSEEN = 0;
  const ON_PATH = 1;
  const DONE = 2;
  const state = new Map<string, number>();
  const path: string[] = [];
  const visit = (code: string): string[] | null => {
    const current = state.get(code) ?? UNSEEN;
    if (current === ON_PATH) {
      const start = path.indexOf(code);
      return [...path.slice(start), code];
    }
    if (current === DONE) return null;
    state.set(code, ON_PATH);
    path.push(code);
    for (const next of deps.get(code) ?? []) {
      const cycle = visit(next);
      if (cycle !== null) return cycle;
    }
    path.pop();
    state.set(code, DONE);
    return null;
  };
  for (const code of deps.keys()) {
    if ((state.get(code) ?? UNSEEN) === UNSEEN) {
      const cycle = visit(code);
      if (cycle !== null) return cycle;
    }
  }
  return null;
}

/** Throws PayrollError('payroll_table_invalid') on the first broken band. */
export function validateBands(rows: readonly PayrollTableBand[]): void {
  const fail = (band: number, message: string): never => {
    throw new PayrollError('payroll_table_invalid', message, { band: String(band) });
  };
  for (let index = 0; index < rows.length; index += 1) {
    const band = rows[index];
    if (band === undefined) continue;
    const n = index + 1;
    const from = new Dec(band.from);
    const to = band.to === null ? null : new Dec(band.to);
    const rate = new Dec(band.rate);
    const fixed = new Dec(band.fixed);
    const last = n === rows.length;
    if (n === 1 && from.lt(0)) {
      fail(n, 'Band 1: the first band starts at 0 or more');
    }
    if (to !== null && to.lte(from)) {
      fail(n, `Band ${n}: "to" must be above "from"`);
    }
    if (rate.gt(100)) {
      fail(n, `Band ${n}: the rate is at most 100 percent`);
    }
    if (fixed.lt(0)) {
      fail(n, `Band ${n}: the fixed amount is 0 or more`);
    }
    if (to === null && !last) {
      fail(n, `Band ${n}: only the last band has no upper limit`);
    }
    if (to !== null && last) {
      fail(n, `Band ${n}: the last band has no upper limit`);
    }
    if (index > 0) {
      const previous = rows[index - 1];
      if (previous === undefined || previous.to === null) continue;
      if (!from.eq(new Dec(previous.to))) {
        fail(n, `Band ${n}: it must start where band ${n - 1} ends (${previous.to})`);
      }
    }
  }
}
