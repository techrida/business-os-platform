// Recursive-descent parser of the payroll formula language (P7 F28). Pure: no Nest, no database, no eval.
import { FormulaError, tokenize, type Token } from './tokens';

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

type FunctionName = (typeof FORMULA_FUNCTIONS)[number];
const isFunctionName = (name: string): name is FunctionName =>
  (FORMULA_FUNCTIONS as readonly string[]).includes(name);

const COMPARATORS = ['<', '<=', '>', '>=', '==', '!='] as const;
type Comparator = (typeof COMPARATORS)[number];
const isComparator = (text: string): text is Comparator =>
  (COMPARATORS as readonly string[]).includes(text);

class Parser {
  private index = 0;

  constructor(private readonly tokens: readonly Token[]) {}

  private peek(): Token {
    return this.tokens[this.index] ?? { kind: 'end', pos: 0 };
  }

  private take(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private isOp(text: string): boolean {
    const token = this.peek();
    return token.kind === 'op' && token.text === text;
  }

  private enter(pos: number, depth: number): number {
    if (depth > MAX_FORMULA_DEPTH) {
      throw new FormulaError(
        pos,
        `The formula is nested too deeply (at most ${MAX_FORMULA_DEPTH} levels)`,
      );
    }
    return depth;
  }

  parse(): FormulaNode {
    if (this.peek().kind === 'end') throw new FormulaError(0, 'Write a formula');
    const node = this.compare(0);
    const token = this.peek();
    if (token.kind !== 'end') {
      throw new FormulaError(token.pos, `Unexpected "${token.text}"`);
    }
    checkComparisons(node, false);
    return node;
  }

  private compare(depth: number): FormulaNode {
    const left = this.sum(depth);
    const token = this.peek();
    if (token.kind === 'op' && isComparator(token.text)) {
      this.take();
      const right = this.sum(depth);
      return { type: 'compare', op: token.text, left, right, pos: token.pos };
    }
    return left;
  }

  private sum(depth: number): FormulaNode {
    let left = this.product(depth);
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'op' || (token.text !== '+' && token.text !== '-')) return left;
      this.take();
      const right = this.product(depth);
      left = { type: 'binary', op: token.text, left, right, pos: token.pos };
    }
  }

  private product(depth: number): FormulaNode {
    let left = this.unary(depth);
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'op' || (token.text !== '*' && token.text !== '/')) return left;
      this.take();
      const right = this.unary(depth);
      left = { type: 'binary', op: token.text, left, right, pos: token.pos };
    }
  }

  private unary(depth: number): FormulaNode {
    const token = this.peek();
    if (token.kind === 'op' && token.text === '-') {
      this.take();
      const nextDepth = this.enter(token.pos, depth + 1);
      return { type: 'negate', arg: this.unary(nextDepth), pos: token.pos };
    }
    return this.primary(depth);
  }

  private primary(depth: number): FormulaNode {
    const token = this.peek();
    if (token.kind === 'end') {
      throw new FormulaError(token.pos, 'The formula ends too early');
    }
    if (token.kind === 'number') {
      this.take();
      return { type: 'number', value: token.text, pos: token.pos };
    }
    if (token.kind === 'name') {
      const next = this.tokens[this.index + 1];
      if (next?.kind === 'op' && next.text === '(') {
        return this.call(token, depth);
      }
      if (isFunctionName(token.text)) {
        throw new FormulaError(
          token.pos,
          `${token.text} needs brackets, for example ${token.text}(...)`,
        );
      }
      this.take();
      if (token.text.startsWith('_')) {
        throw new FormulaError(token.pos, `Unexpected character ${JSON.stringify('_')}`);
      }
      const first = token.text.charAt(0);
      if (first >= 'A' && first <= 'Z') {
        if (!/^[A-Z][A-Z0-9_]*$/.test(token.text)) {
          throw new FormulaError(token.pos, `Component codes are upper case: ${token.text}`);
        }
        return { type: 'component', code: token.text, pos: token.pos };
      }
      if (!/^[a-z][a-z0-9_]*$/.test(token.text)) {
        throw new FormulaError(
          token.pos,
          `Parameter and input names are lower case: ${token.text}`,
        );
      }
      return { type: 'name', name: token.text, pos: token.pos };
    }
    if (token.kind === 'op' && token.text === '(') {
      this.take();
      const nextDepth = this.enter(token.pos, depth + 1);
      const inner = this.compare(nextDepth);
      if (!this.isOp(')')) throw new FormulaError(token.pos, 'Missing )');
      this.take();
      return inner;
    }
    throw new FormulaError(token.pos, 'Expected a number, a name or (');
  }

  private call(name: Token & { kind: 'name' }, depth: number): FormulaNode {
    this.take();
    this.take();
    if (!isFunctionName(name.text)) {
      throw new FormulaError(name.pos, `Unknown function ${name.text}`);
    }
    const nextDepth = this.enter(name.pos, depth + 1);
    const args: FormulaNode[] = [];
    if (!this.isOp(')')) {
      for (;;) {
        args.push(this.compare(nextDepth));
        if (args.length > 20) {
          throw new FormulaError(name.pos, 'At most 20 values in a function');
        }
        if (!this.isOp(',')) break;
        this.take();
      }
    }
    if (!this.isOp(')')) throw new FormulaError(name.pos, 'Missing )');
    this.take();
    return this.buildCall(name.text, name.pos, args);
  }

  private buildCall(fn: FunctionName, pos: number, args: FormulaNode[]): FormulaNode {
    if (fn === 'min' || fn === 'max') {
      if (args.length < 2) {
        throw new FormulaError(pos, `${fn} needs at least two values`);
      }
      return { type: 'call', fn, args, pos };
    }
    if (fn === 'round') {
      const places = args[1];
      if (
        args.length !== 2 ||
        places === undefined ||
        places.type !== 'number' ||
        !isPlaces(places.value)
      ) {
        throw new FormulaError(
          pos,
          'round needs a value and a number of decimal places from 0 to 6',
        );
      }
      return { type: 'call', fn, args, pos };
    }
    if (fn === 'if') {
      const first = args[0];
      if (args.length !== 3 || first === undefined || first.type !== 'compare') {
        throw new FormulaError(
          pos,
          'if needs a comparison and two values, for example if(BASIC > 50000, 1, 0)',
        );
      }
      return { type: 'call', fn, args, pos };
    }
    if (fn === 'prorate') {
      if (args.length !== 3) {
        throw new FormulaError(
          pos,
          'prorate needs an amount, the days counted and the days in the period',
        );
      }
      return { type: 'call', fn, args, pos };
    }
    const key = args[0];
    const value = args[1];
    if (args.length !== 2 || key === undefined || key.type !== 'name' || value === undefined) {
      throw new FormulaError(
        pos,
        'band needs a table key and a value, for example band(income_tax, BASIC * 12)',
      );
    }
    return { type: 'band', key: key.name, value, pos: key.pos };
  }
}

/** True for a number node value that is a whole number from 0 to 6. */
function isPlaces(value: string): boolean {
  const [whole = '', fraction] = value.split('.');
  if (fraction !== undefined && !/^0+$/.test(fraction)) return false;
  const digits = whole.replace(/^0+(?=\d)/, '');
  return digits.length === 1 && digits >= '0' && digits <= '6';
}

/** A comparison is allowed only as the first argument of if(...). */
function checkComparisons(node: FormulaNode, allowed: boolean): void {
  if (node.type === 'compare') {
    if (!allowed) {
      throw new FormulaError(node.pos, 'A comparison can only be the first value of if(...)');
    }
    checkComparisons(node.left, false);
    checkComparisons(node.right, false);
    return;
  }
  if (node.type === 'negate') {
    checkComparisons(node.arg, false);
    return;
  }
  if (node.type === 'binary') {
    checkComparisons(node.left, false);
    checkComparisons(node.right, false);
    return;
  }
  if (node.type === 'call') {
    node.args.forEach((arg, i) => checkComparisons(arg, node.fn === 'if' && i === 0));
    return;
  }
  if (node.type === 'band') {
    checkComparisons(node.value, false);
  }
}

export function parseFormula(source: string): FormulaNode {
  return new Parser(tokenize(source)).parse();
}

/** Every component code, lower-case name and band key the tree uses, each with the position of its first use. */
export function formulaNames(node: FormulaNode): {
  components: Map<string, number>;
  names: Map<string, number>;
  tables: Map<string, number>;
} {
  const components = new Map<string, number>();
  const names = new Map<string, number>();
  const tables = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, pos: number) => {
    if (!map.has(key)) map.set(key, pos);
  };
  const visit = (current: FormulaNode): void => {
    switch (current.type) {
      case 'number':
        return;
      case 'component':
        add(components, current.code, current.pos);
        return;
      case 'name':
        add(names, current.name, current.pos);
        return;
      case 'negate':
        visit(current.arg);
        return;
      case 'binary':
      case 'compare':
        visit(current.left);
        visit(current.right);
        return;
      case 'call':
        for (const arg of current.args) visit(arg);
        return;
      case 'band':
        add(tables, current.key, current.pos);
        visit(current.value);
        return;
    }
  };
  visit(node);
  return { components, names, tables };
}
