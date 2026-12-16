import type { BankMatchSuggestionDto } from '@bos/contracts';

export interface SuggestStatementLine {
  id: string;
  txnDate: string;
  lineNo: number;
  signed: string;
  reference: string | null;
  description: string;
}

export interface SuggestBookLine {
  journalLineId: string;
  date: string;
  signed: string;
  sourceNumber: string | null;
  memo: string | null;
}

export function suggestMatches(
  _statement: readonly SuggestStatementLine[],
  _book: readonly SuggestBookLine[],
): BankMatchSuggestionDto[] {
  throw new Error('not implemented');
}

export function dayDistance(_a: string, _b: string): number {
  throw new Error('not implemented');
}
