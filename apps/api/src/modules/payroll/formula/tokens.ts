// Tokenizer of the payroll formula language (P7 F28). Pure: no Nest, no database, no eval.

export type Token =
  | { kind: 'number'; text: string; pos: number }
  | { kind: 'name'; text: string; pos: number }
  | {
      kind: 'op';
      text: '+' | '-' | '*' | '/' | '(' | ')' | ',' | '<' | '<=' | '>' | '>=' | '==' | '!=';
      pos: number;
    }
  | { kind: 'end'; pos: number };

export class FormulaError extends Error {
  constructor(
    readonly position: number,
    message: string,
    readonly componentCode?: string,
  ) {
    super(message);
  }
}

export function tokenize(_source: string): Token[] {
  throw new Error('not implemented');
}
