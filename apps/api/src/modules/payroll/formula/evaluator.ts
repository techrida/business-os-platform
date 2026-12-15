// Evaluator of the payroll formula language (P7 F28). Pure: exact decimal arithmetic only, no eval.
import {
  PAYROLL_FORMULA_INPUTS,
  type PayrollComponentCalc,
  type PayrollComponentKind,
} from '@bos/contracts';
import type { PayrollBandRow } from '@bos/db';
import { Dec } from '@bos/locale';

import { findCycle } from '../config/payroll-config.rules';
import { FormulaError, formulaNames, parseFormula, type FormulaNode } from './parser';

export { FormulaError };

export interface FormulaEnv {
  component(code: string, pos: number): Dec;
  name(name: string, pos: number): Dec;
  band(key: string, value: Dec, pos: number): Dec;
}

const MAX_RESULT = new Dec('1e15');
const HALF_UP = Dec.ROUND_HALF_UP;
const INPUT_NAMES: ReadonlySet<string> = new Set(PAYROLL_FORMULA_INPUTS);

function checked(value: Dec, pos: number): Dec {
  if (!value.isFinite() || value.abs().gte(MAX_RESULT)) {
    throw new FormulaError(pos, 'The result is too large');
  }
  return value;
}

export function evaluateFormula(node: FormulaNode, env: FormulaEnv): Dec {
  switch (node.type) {
    case 'number':
      return checked(new Dec(node.value), node.pos);
    case 'component':
      return checked(env.component(node.code, node.pos), node.pos);
    case 'name':
      return checked(env.name(node.name, node.pos), node.pos);
    case 'negate':
      return checked(evaluateFormula(node.arg, env).neg(), node.pos);
    case 'binary': {
      const left = evaluateFormula(node.left, env);
      const right = evaluateFormula(node.right, env);
      switch (node.op) {
        case '+':
          return checked(left.plus(right), node.pos);
        case '-':
          return checked(left.minus(right), node.pos);
        case '*':
          return checked(left.times(right), node.pos);
        case '/':
          if (right.isZero()) throw new FormulaError(node.pos, 'Division by zero');
          return checked(left.div(right), node.pos);
      }
      break;
    }
    case 'compare': {
      const left = evaluateFormula(node.left, env);
      const right = evaluateFormula(node.right, env);
      const result =
        node.op === '<'
          ? left.lt(right)
          : node.op === '<='
            ? left.lte(right)
            : node.op === '>'
              ? left.gt(right)
              : node.op === '>='
                ? left.gte(right)
                : node.op === '=='
                  ? left.eq(right)
                  : !left.eq(right);
      return new Dec(result ? 1 : 0);
    }
    case 'call': {
      const [first, second, third] = node.args;
      if (node.fn === 'min' || node.fn === 'max') {
        const values = node.args.map((arg) => evaluateFormula(arg, env));
        const result = node.fn === 'min' ? Dec.min(...values) : Dec.max(...values);
        return checked(new Dec(result), node.pos);
      }
      if (node.fn === 'round') {
        if (first === undefined || second === undefined || second.type !== 'number') {
          throw new FormulaError(
            node.pos,
            'round needs a value and a number of decimal places from 0 to 6',
          );
        }
        const value = evaluateFormula(first, env);
        return checked(value.toDecimalPlaces(Number(second.value), HALF_UP), node.pos);
      }
      if (node.fn === 'if') {
        if (first === undefined || second === undefined || third === undefined) {
          throw new FormulaError(
            node.pos,
            'if needs a comparison and two values, for example if(BASIC > 50000, 1, 0)',
          );
        }
        const condition = evaluateFormula(first, env);
        return condition.isZero() ? evaluateFormula(third, env) : evaluateFormula(second, env);
      }
      if (first === undefined || second === undefined || third === undefined) {
        throw new FormulaError(
          node.pos,
          'prorate needs an amount, the days counted and the days in the period',
        );
      }
      const amount = evaluateFormula(first, env);
      const counted = evaluateFormula(second, env);
      const total = evaluateFormula(third, env);
      if (total.isZero()) {
        throw new FormulaError(node.pos, 'prorate: the days in the period are zero');
      }
      return checked(amount.times(counted).div(total), node.pos);
    }
    case 'band':
      return checked(env.band(node.key, evaluateFormula(node.value, env), node.pos), node.pos);
  }
}

/** fixed + (value - from) * rate / 100 for the band holding value; 0 below the first band. Rows already validated. */
export function bandAmount(rows: readonly PayrollBandRow[], value: Dec): Dec {
  for (const row of rows) {
    const from = new Dec(row.from);
    if (value.gte(from) && (row.to === null || value.lt(new Dec(row.to)))) {
      return new Dec(row.fixed).plus(value.minus(from).times(new Dec(row.rate)).div(100));
    }
  }
  return new Dec(0);
}

export interface CalcComponent {
  id: string;
  code: string;
  kind: PayrollComponentKind;
  calc: PayrollComponentCalc;
  version: {
    id: string;
    formula: string | null;
    params: Readonly<Record<string, string>>;
    isExample: boolean;
  };
}

export interface CalcTable {
  key: string;
  dimension: Readonly<Record<string, string>>;
  rows: readonly PayrollBandRow[];
  isExample: boolean;
}

export interface CalcInput {
  components: readonly CalcComponent[];
  tables: readonly CalcTable[];
  amounts: ReadonlyMap<string, Dec>;
  inputs: Readonly<Record<string, string>>;
  dimension: Readonly<Record<string, string>>;
}

export interface CalcLine {
  componentId: string;
  code: string;
  kind: PayrollComponentKind;
  amount: Dec;
  inputs: Record<string, string>;
}

export interface CalcResult {
  lines: CalcLine[];
  gross: Dec;
  deductions: Dec;
  net: Dec;
  usesExample: boolean;
}

export function calculateComponents(input: CalcInput): CalcResult {
  const trees = new Map<string, FormulaNode>();
  for (const component of input.components) {
    if (component.calc !== 'formula' && component.calc !== 'table') continue;
    try {
      trees.set(component.id, parseFormula(component.version.formula ?? ''));
    } catch (error) {
      if (error instanceof FormulaError) {
        throw new FormulaError(error.position, error.message, component.code);
      }
      throw error;
    }
  }
  const inputCodes = new Set(input.components.map((component) => component.code));
  const deps = new Map<string, string[]>();
  for (const component of input.components) {
    const tree = trees.get(component.id);
    if (tree === undefined) {
      deps.set(component.code, []);
      continue;
    }
    const names = formulaNames(tree);
    for (const [code, pos] of names.components) {
      if (!inputCodes.has(code)) {
        throw new FormulaError(pos, `Unknown component ${code}`, component.code);
      }
    }
    deps.set(component.code, [...names.components.keys()]);
  }
  const cycle = findCycle(deps);
  if (cycle !== null) {
    throw new FormulaError(0, `Formula cycle: ${cycle.join(' -> ')}`, cycle[0] ?? '');
  }
  const order: CalcComponent[] = [];
  const emitted = new Set<string>();
  while (order.length < input.components.length) {
    const next = input.components.find(
      (component) =>
        !emitted.has(component.code) &&
        (deps.get(component.code) ?? []).every((code) => emitted.has(code)),
    );
    if (next === undefined) throw new FormulaError(0, 'Formula cycle');
    emitted.add(next.code);
    order.push(next);
  }

  let usesExample = false;
  const computed = new Map<string, Dec>();
  const linesByCode = new Map<string, CalcLine>();
  const pickTable = (
    key: string,
    dimension: Readonly<Record<string, string>>,
    pos: number,
    owner: string,
  ): CalcTable | null => {
    const candidates = input.tables.filter(
      (table) =>
        table.key === key &&
        Object.entries(table.dimension).every(
          ([name, value]) => Object.hasOwn(dimension, name) && dimension[name] === value,
        ),
    );
    let best: CalcTable[] = [];
    let bestCount = -1;
    for (const table of candidates) {
      const count = Object.keys(table.dimension).length;
      if (count > bestCount) {
        best = [table];
        bestCount = count;
      } else if (count === bestCount) {
        best.push(table);
      }
    }
    if (best.length > 1) {
      throw new FormulaError(
        pos,
        `Two band tables ${key} match; give them different dimensions`,
        owner,
      );
    }
    return best[0] ?? null;
  };

  for (const component of order) {
    const used: Record<string, string> = {};
    let amount: Dec;
    const tree = trees.get(component.id);
    if (tree === undefined) {
      amount = input.amounts.get(component.id) ?? new Dec(0);
    } else {
      const params = component.version.params;
      const env: FormulaEnv = {
        component: (code, pos) => {
          const value = computed.get(code);
          if (value === undefined) {
            throw new FormulaError(pos, `Unknown component ${code}`, component.code);
          }
          return value;
        },
        name: (name, pos) => {
          if (Object.hasOwn(params, name)) {
            const value = params[name] ?? '0';
            used[name] = value;
            return new Dec(value);
          }
          if (INPUT_NAMES.has(name)) {
            const value = input.inputs[name] ?? '0';
            used[name] = value;
            return new Dec(value);
          }
          throw new FormulaError(pos, `Unknown name ${name}`, component.code);
        },
        band: (key, value, pos) => {
          const table = pickTable(key, input.dimension, pos, component.code);
          if (table === null) {
            throw new FormulaError(pos, `No band table ${key} for this day`, component.code);
          }
          if (table.isExample) usesExample = true;
          return bandAmount(table.rows, value);
        },
      };
      try {
        amount = evaluateFormula(tree, env);
      } catch (error) {
        if (error instanceof FormulaError && error.componentCode === undefined) {
          throw new FormulaError(error.position, error.message, component.code);
        }
        throw error;
      }
    }
    amount = amount.toDecimalPlaces(2, HALF_UP);
    if (amount.isNegative() && !amount.isZero()) {
      throw new FormulaError(0, `${component.code} is below zero`, component.code);
    }
    if (component.version.isExample) usesExample = true;
    computed.set(component.code, amount);
    linesByCode.set(component.code, {
      componentId: component.id,
      code: component.code,
      kind: component.kind,
      amount,
      inputs: used,
    });
  }

  const lines = input.components.map((component) => {
    const line = linesByCode.get(component.code);
    if (line === undefined) throw new Error(`missing payroll line for ${component.code}`);
    return line;
  });
  let gross = new Dec(0);
  let deductions = new Dec(0);
  for (const line of lines) {
    if (line.kind === 'earning') gross = gross.plus(line.amount);
    else if (line.kind === 'deduction' || line.kind === 'recovery') {
      deductions = deductions.plus(line.amount);
    }
  }
  return {
    lines,
    gross,
    deductions,
    net: gross.minus(deductions),
    usesExample,
  };
}
