// Recursive-descent parser of the payroll formula language (P7 F28). Pure: no Nest, no database, no eval.
import { FormulaError } from './tokens';

export { FormulaError };

export type FormulaNode =
  | { type: 'number'; value: string; pos: number }
  | { type: 'component'; code: string; pos: number }
  | { type: 'name'; name: string; pos: number }
  | { type: 'negate'; arg: FormulaNode; pos: number }
  | {
      type: 'binary';
      op: '+' | '-' | '*' | '/';
      left: FormulaNode;
      right: FormulaNode;
      pos: number;
    }
  | {
      type: 'compare';
      op: '<' | '<=' | '>' | '>=' | '==' | '!=';
      left: FormulaNode;
      right: FormulaNode;
      pos: number;
    }
  | {
      type: 'call';
      fn: 'min' | 'max' | 'round' | 'if' | 'prorate';
      args: FormulaNode[];
      pos: number;
    }
  | { type: 'band'; key: string; value: FormulaNode; pos: number };

export const FORMULA_FUNCTIONS = ['min', 'max', 'round', 'if', 'band', 'prorate'] as const;
export const MAX_FORMULA_DEPTH = 25;

export function parseFormula(_source: string): FormulaNode {
  throw new Error('not implemented');
}

/** Every component code, lower-case name and band key the tree uses, each with the position of its first use. */
export function formulaNames(_node: FormulaNode): {
  components: Map<string, number>;
  names: Map<string, number>;
  tables: Map<string, number>;
} {
  throw new Error('not implemented');
}
