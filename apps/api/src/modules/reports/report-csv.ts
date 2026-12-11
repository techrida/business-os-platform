import type { ReportColumn, ReportResult } from '@bos/contracts';
export function csvCell(_value: string | null | undefined): string { throw new Error('not implemented'); }
export function csvDocument(_rows: readonly (readonly (string | null | undefined)[])[]): string { throw new Error('not implemented'); }
export function reportCsv(_columns: readonly ReportColumn[], _rows: ReportResult['rows']): string { throw new Error('not implemented'); }
