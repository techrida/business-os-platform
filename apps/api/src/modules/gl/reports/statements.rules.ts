import type {
  CashFlowTag,
  GlAccountType,
  ReportLayoutKind,
  ReportLayoutLineKind,
  ReportLineSelector,
} from '@bos/contracts';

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

export function matchesSelector(_account: StmtAccount, _selector: ReportLineSelector): boolean {
  throw new Error('not implemented');
}

export function parseFormula(_formula: string): { sign: 1 | -1; lineNo: number }[] | null {
  throw new Error('not implemented');
}

export function validateLayout(
  _lines: readonly StmtLine[],
): { lineNo: number; problem: string } | null {
  throw new Error('not implemented');
}

export function mappingProblems(
  _kind: ReportLayoutKind,
  _lines: readonly StmtLine[],
  _accounts: readonly StmtAccount[],
): { unmapped: string[]; duplicated: string[] } {
  throw new Error('not implemented');
}

export function evaluateLayout(
  _lines: readonly StmtLine[],
  _accounts: readonly StmtAccount[],
  _sums: ReadonlyMap<string, string>,
): EvaluatedLine[] {
  throw new Error('not implemented');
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
      return [];
  }
}
