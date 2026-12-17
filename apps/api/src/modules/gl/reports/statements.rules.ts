import type {
  CashFlowTag,
  GlAccountType,
  ReportLayoutKind,
  ReportLayoutLineKind,
  ReportLineSelector,
} from '@bos/contracts';
import { Dec, moneyToString, parseMoney } from '@bos/money-rules';

export interface StmtAccount {
  id: string;
  code: string;
  name: string;
  type: GlAccountType;
  isPostable: boolean;
  cashFlowTag: CashFlowTag | null;
}

export interface StmtLine {
  lineNo: number;
  label: string;
  parentLineNo: number | null;
  kind: ReportLayoutLineKind;
  selector: ReportLineSelector;
  sign: 1 | -1;
}

export interface EvaluatedLine {
  lineNo: number;
  label: string;
  depth: number;
  kind: ReportLayoutLineKind;
  amount: string;
  accounts: { id: string; code: string; name: string; amount: string }[];
}

export function matchesSelector(account: StmtAccount, selector: ReportLineSelector): boolean {
  if (!account.isPostable) return false;
  if (
    !selector.types &&
    !selector.codeFrom &&
    !selector.codeTo &&
    !selector.codes?.length &&
    !selector.cashFlowTag
  ) {
    return false;
  }

  const tag = account.cashFlowTag ?? 'operating';
  return (
    (!selector.types || selector.types.includes(account.type)) &&
    (!selector.codeFrom || account.code >= selector.codeFrom) &&
    (!selector.codeTo || account.code <= selector.codeTo) &&
    (!selector.codes || selector.codes.includes(account.code)) &&
    (!selector.cashFlowTag || selector.cashFlowTag === tag)
  );
}

export function parseFormula(formula: string): { sign: 1 | -1; lineNo: number }[] | null {
  const compact = formula.replaceAll(' ', '');
  if (!/^[+-]?L\d+([+-]L\d+)*$/.test(compact)) return null;

  const terms = compact.match(/[+-]?L\d+/g);
  if (!terms) return null;
  const parsed: { sign: 1 | -1; lineNo: number }[] = [];
  for (const term of terms) {
    const lineNo = Number(term.slice(term.startsWith('+') || term.startsWith('-') ? 2 : 1));
    if (!Number.isSafeInteger(lineNo) || lineNo < 1) return null;
    parsed.push({ sign: term.startsWith('-') ? -1 : 1, lineNo });
  }
  return parsed;
}

export function validateLayout(
  lines: readonly StmtLine[],
): { lineNo: number; problem: string } | null {
  const ordered = [...lines].sort((a, b) => a.lineNo - b.lineNo);
  const existing = new Set(ordered.map((line) => line.lineNo));
  const seen = new Set<number>();

  for (const line of ordered) {
    if (seen.has(line.lineNo)) return { lineNo: line.lineNo, problem: 'line number used twice' };
    seen.add(line.lineNo);

    if (
      line.parentLineNo !== null &&
      (!existing.has(line.parentLineNo) || line.parentLineNo >= line.lineNo)
    ) {
      return { lineNo: line.lineNo, problem: 'parent must be an earlier line' };
    }

    const selector = line.selector;
    const keys = Object.keys(selector);
    if (line.kind === 'accounts') {
      const hasSelection =
        Boolean(selector.types?.length) ||
        Boolean(selector.codeFrom) ||
        Boolean(selector.codeTo) ||
        Boolean(selector.codes?.length) ||
        Boolean(selector.cashFlowTag);
      if (!hasSelection || selector.lines !== undefined || selector.formula !== undefined) {
        return { lineNo: line.lineNo, problem: 'an accounts line needs a selection' };
      }
    } else if (line.kind === 'subtotal') {
      const refs = selector.lines;
      if (
        !refs?.length ||
        refs.some((lineNo) => !existing.has(lineNo) || lineNo >= line.lineNo) ||
        keys.some((key) => key !== 'lines')
      ) {
        return { lineNo: line.lineNo, problem: 'a subtotal adds earlier lines only' };
      }
    } else {
      const terms = selector.formula ? parseFormula(selector.formula) : null;
      if (
        !terms ||
        terms.some(({ lineNo }) => !existing.has(lineNo) || lineNo >= line.lineNo) ||
        keys.some((key) => key !== 'formula')
      ) {
        return { lineNo: line.lineNo, problem: 'the formula can use earlier lines only' };
      }
    }
  }

  return null;
}

export function mappingProblems(
  kind: ReportLayoutKind,
  lines: readonly StmtLine[],
  accounts: readonly StmtAccount[],
): { unmapped: string[]; duplicated: string[] } {
  const candidates = accounts.filter(
    (account) =>
      account.isPostable &&
      (kind !== 'profit_and_loss' || account.type === 'income' || account.type === 'expense'),
  );
  const unmapped = new Set<string>();
  const duplicated = new Set<string>();

  for (const account of candidates) {
    const matchingLines = lines.filter(
      (line) => line.kind === 'accounts' && matchesSelector(account, line.selector),
    ).length;
    if (matchingLines === 0) unmapped.add(account.code);
    if (matchingLines > 1) duplicated.add(account.code);
  }

  if (kind === 'profit_and_loss') {
    for (const account of accounts) {
      if (
        account.isPostable &&
        account.type !== 'income' &&
        account.type !== 'expense' &&
        lines.some((line) => line.kind === 'accounts' && matchesSelector(account, line.selector))
      ) {
        duplicated.add(account.code);
      }
    }
  }

  return {
    unmapped: [...unmapped].sort((a, b) => a.localeCompare(b)),
    duplicated: [...duplicated].sort((a, b) => a.localeCompare(b)),
  };
}

export function evaluateLayout(
  lines: readonly StmtLine[],
  accounts: readonly StmtAccount[],
  sums: ReadonlyMap<string, string>,
): EvaluatedLine[] {
  const ordered = [...lines].sort((a, b) => a.lineNo - b.lineNo);
  const byLineNo = new Map(ordered.map((line) => [line.lineNo, line]));
  const shown = new Map<number, Dec>();
  const zero = () => new Dec(0);
  const signValue = (value: Dec, sign: 1 | -1) => (sign === 1 ? value : value.negated());

  return ordered.map((line) => {
    let amount = zero();
    const evaluatedAccounts: EvaluatedLine['accounts'] = [];

    if (line.kind === 'accounts') {
      const selected = accounts
        .filter((account) => matchesSelector(account, line.selector))
        .sort(
          (a, b) =>
            a.code.localeCompare(b.code, undefined, { sensitivity: 'base' }) ||
            a.id.localeCompare(b.id),
        );
      for (const account of selected) {
        const accountAmount = signValue(parseMoney(sums.get(account.id) ?? '0'), line.sign);
        amount = amount.plus(accountAmount);
        if (!accountAmount.isZero()) {
          evaluatedAccounts.push({
            id: account.id,
            code: account.code,
            name: account.name,
            amount: moneyToString(accountAmount),
          });
        }
      }
    } else if (line.kind === 'subtotal') {
      const subtotal = (line.selector.lines ?? []).reduce(
        (sum, lineNo) => sum.plus(shown.get(lineNo) ?? zero()),
        zero(),
      );
      amount = signValue(subtotal, line.sign);
    } else {
      const terms = parseFormula(line.selector.formula ?? '');
      if (!terms) throw new Error(`Invalid formula on report line ${line.lineNo}`);
      const formula = terms.reduce((sum, term) => {
        const value = shown.get(term.lineNo) ?? zero();
        return sum.plus(signValue(value, term.sign));
      }, zero());
      amount = signValue(formula, line.sign);
    }

    let depth = 0;
    let parentLineNo = line.parentLineNo;
    while (parentLineNo !== null) {
      depth++;
      parentLineNo = byLineNo.get(parentLineNo)?.parentLineNo ?? null;
    }

    shown.set(line.lineNo, amount);
    return {
      lineNo: line.lineNo,
      label: line.label,
      depth,
      kind: line.kind,
      amount: moneyToString(amount),
      accounts: evaluatedAccounts,
    };
  });
}

export function templateLines(kind: ReportLayoutKind): StmtLine[] {
  const line = (
    lineNo: number,
    label: string,
    kind: ReportLayoutLineKind,
    selector: ReportLineSelector,
    sign: 1 | -1,
  ): StmtLine => ({ lineNo, label, parentLineNo: null, kind, selector, sign });

  switch (kind) {
    case 'profit_and_loss':
      return [
        line(1, 'Income', 'accounts', { types: ['income'] }, -1),
        line(2, 'Expenses', 'accounts', { types: ['expense'] }, 1),
        line(3, 'Net profit', 'formula', { formula: 'L1 - L2' }, 1),
      ];
    case 'balance_sheet':
      return [
        line(1, 'Assets', 'accounts', { types: ['asset'] }, 1),
        line(2, 'Liabilities', 'accounts', { types: ['liability'] }, -1),
        line(3, 'Equity', 'accounts', { types: ['equity'] }, -1),
        line(4, 'Profit not yet closed', 'accounts', { types: ['income', 'expense'] }, -1),
        line(5, 'Total liabilities and equity', 'subtotal', { lines: [2, 3, 4] }, 1),
      ];
    case 'cash_flow':
      return [
        line(1, 'Net profit', 'accounts', { types: ['income', 'expense'] }, -1),
        line(
          2,
          'Changes in operating balances',
          'accounts',
          { types: ['asset', 'liability', 'equity'], cashFlowTag: 'operating' },
          -1,
        ),
        line(3, 'Cash from operations', 'subtotal', { lines: [1, 2] }, 1),
        line(
          4,
          'Cash from investing',
          'accounts',
          { types: ['asset', 'liability', 'equity'], cashFlowTag: 'investing' },
          -1,
        ),
        line(
          5,
          'Cash from financing',
          'accounts',
          { types: ['asset', 'liability', 'equity'], cashFlowTag: 'financing' },
          -1,
        ),
        line(6, 'Net change in cash', 'subtotal', { lines: [3, 4, 5] }, 1),
        line(
          7,
          'Change in bank and cash',
          'accounts',
          { types: ['asset', 'liability', 'equity'], cashFlowTag: 'cash' },
          1,
        ),
      ];
  }
}
