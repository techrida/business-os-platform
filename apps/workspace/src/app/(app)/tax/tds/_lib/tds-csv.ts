import type { TdsRegister, TdsRegisterDto } from '@bos/contracts';

import { csvDocument } from '@/lib/csv';

const PARTY: Record<TdsRegister, [string, string]> = {
  deducted: ['Vendor', 'Bill'],
  withheld: ['Customer', 'Receipt'],
};

/** One TDS register as CSV with the server's raw amounts; an unreviewed register says so on its first line. */
export function tdsCsv(register: TdsRegister, dto: TdsRegisterDto): string {
  const [party, document] = PARTY[register];
  const rows: (string | null)[][] = [
    ...(dto.reviewed ? [] : [['Not reviewed by an accountant']]),
    [
      'Date',
      party,
      'PAN',
      document,
      'Code',
      'Rate (%)',
      'Base (NPR)',
      'TDS (NPR)',
      'Deposited (NPR)',
    ],
    ...dto.rows.map((row) => [
      row.date,
      row.party.name,
      row.pan,
      row.documentNumber,
      row.withholdingCode,
      row.ratePercent,
      row.baseNpr,
      row.tdsNpr,
      row.paidNpr,
    ]),
    ['Total', '', '', '', '', '', dto.totalBaseNpr, dto.totalTdsNpr, ''],
  ];
  return csvDocument(rows);
}
