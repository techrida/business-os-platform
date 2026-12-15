// Evaluator of the payroll formula language (P7 F28). Pure: exact decimal arithmetic only, no eval.
import type { PayrollComponentCalc, PayrollComponentKind } from '@bos/contracts';
import type { PayrollBandRow } from '@bos/db';
import type { Dec } from '@bos/locale';

import { FormulaError, type FormulaNode } from './parser';

export { FormulaError };

export interface FormulaEnv {
  component(code: string, pos: number): Dec;
  name(name: string, pos: number): Dec;
  band(key: string, value: Dec, pos: number): Dec;
}

export function evaluateFormula(_node: FormulaNode, _env: FormulaEnv): Dec {
  throw new Error('not implemented');
}

/** fixed + (value - from) * rate / 100 for the band holding value; 0 below the first band. Rows already validated. */
export function bandAmount(_rows: readonly PayrollBandRow[], _value: Dec): Dec {
  throw new Error('not implemented');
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

export function calculateComponents(_input: CalcInput): CalcResult {
  throw new Error('not implemented');
}
