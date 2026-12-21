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

const isDigit = (ch: string) => ch >= '0' && ch <= '9';
const isAsciiLetter = (ch: string) => (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z');
const isNameChar = (ch: string) => isAsciiLetter(ch) || isDigit(ch) || ch === '_';
const ONE_CHAR_OPS = '+-*/()<>,';
const MAX_TOKENS = 400;

export function tokenize(source: string): Token[] {
  if (source.length > 2000) {
    throw new FormulaError(2000, 'The formula is longer than 2000 characters');
  }
  const tokens: Token[] = [];
  let i = 0;
  const push = (token: Token): void => {
    tokens.push(token);
    if (tokens.length > MAX_TOKENS) {
      const extra = tokens[MAX_TOKENS];
      if (extra !== undefined) {
        throw new FormulaError(extra.pos, 'The formula has too many parts (at most 400)');
      }
    }
  };
  while (i < source.length) {
    const ch = source.charAt(i);
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (isDigit(ch)) {
      const start = i;
      while (i < source.length && isDigit(source.charAt(i))) i += 1;
      const whole = i - start;
      if (source.charAt(i) === '.' && isDigit(source.charAt(i + 1))) {
        i += 1;
        const fractionStart = i;
        while (i < source.length && isDigit(source.charAt(i))) i += 1;
        if (i - fractionStart > 6) {
          throw new FormulaError(
            start,
            'Numbers have at most 15 digits before and 6 after the point',
          );
        }
      }
      if (whole > 15) {
        throw new FormulaError(
          start,
          'Numbers have at most 15 digits before and 6 after the point',
        );
      }
      const next = source.charAt(i);
      if (next !== '' && (isAsciiLetter(next) || next === '_')) {
        throw new FormulaError(i, `Unexpected character ${JSON.stringify(next)}`);
      }
      push({ kind: 'number', text: source.slice(start, i), pos: start });
      continue;
    }
    if (isAsciiLetter(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && isNameChar(source.charAt(i))) i += 1;
      if (i - start > 40) {
        throw new FormulaError(start, 'Names have at most 40 characters');
      }
      push({ kind: 'name', text: source.slice(start, i), pos: start });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '==' || two === '!=') {
      push({ kind: 'op', text: two, pos: i });
      i += 2;
      continue;
    }
    if (ch === '=') {
      throw new FormulaError(i, 'Write == to compare');
    }
    if (ch === '!') {
      throw new FormulaError(i, 'Unexpected character "!"');
    }
    if (ONE_CHAR_OPS.includes(ch)) {
      push({ kind: 'op', text: ch as '+' | '-' | '*' | '/' | '(' | ')' | ',' | '<' | '>', pos: i });
      i += 1;
      continue;
    }
    throw new FormulaError(i, `Unexpected character ${JSON.stringify(ch)}`);
  }
  tokens.push({ kind: 'end', pos: source.length });
  return tokens;
}
