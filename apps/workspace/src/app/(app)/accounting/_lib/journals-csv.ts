import type { AccountLedgerDto, JournalDto, TrialBalanceDto } from '@bos/contracts';
import { csvDocument } from '@/lib/csv';

export async function exportBody(req: Request): Promise<Record<string, string> | null> {
  const type = req.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    const raw: unknown = await req.json().catch(() => null);
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    return Object.fromEntries(
      Object.entries(raw)
        .filter(([, value]) => value !== '' && value !== null && value !== undefined)
        .map(([key, value]) => [key, String(value)]),
    );
  }
  const form = await req.formData().catch(() => null);
  if (!form) return null;
  return Object.fromEntries(
    [...form.entries()].filter(([, value]) => typeof value === 'string' && value !== ''),
  ) as Record<string, string>;
}

export const journalsCsv = (rows: readonly JournalDto[]) =>
  csvDocument([
    [
      'Date',
      'Number',
      'Type',
      'Source',
      'Source number',
      'Memo',
      'Total NPR',
      'Revision',
      'Superseded',
    ],
    ...rows.map((row) => [
      row.accountingDate,
      row.number,
      row.journalType,
      row.sourceType,
      row.sourceNumber,
      row.memo,
      row.totalNpr,
      String(row.revision),
      row.superseded ? 'Yes' : 'No',
    ]),
  ]);

export const ledgerCsv = (ledger: AccountLedgerDto) =>
  csvDocument([
    ['Account', ledger.account.code, ledger.account.name],
    ['Opening balance NPR', ledger.openingNpr],
    [
      'Date',
      'Journal',
      'Source',
      'Source number',
      'Memo',
      'Debit NPR',
      'Credit NPR',
      'Balance NPR',
      'Party',
    ],
    ...ledger.lines.map((line) => [
      line.accountingDate,
      line.journalNumber,
      line.sourceType,
      line.sourceNumber,
      line.memo,
      line.debitNpr,
      line.creditNpr,
      line.balanceNpr,
      line.partyName,
    ]),
    ['Closing balance NPR', ledger.closingNpr],
  ]);

export const trialBalanceCsv = (report: TrialBalanceDto) =>
  csvDocument([
    [
      'Account code',
      'Account',
      'Type',
      'Depth',
      'Opening NPR',
      'Debit NPR',
      'Credit NPR',
      'Closing NPR',
    ],
    ...report.rows.map((row) => [
      row.account.code,
      row.account.name,
      row.type,
      String(row.depth),
      row.openingNpr,
      row.debitNpr,
      row.creditNpr,
      row.closingNpr,
    ]),
    ['Total', '', '', '', '', report.totalDebitNpr, report.totalCreditNpr, ''],
  ]);
