/** Value held by `PeriodPicker` and serialised in URL query parameters (`<periodId>` or `<from>..<to>`). */
export type PeriodPickerValue =
  { kind: 'period'; periodId: string } | { kind: 'range'; from: string; to: string };

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RANGE = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/;

function isValidIsoDate(value: string): boolean {
  const parts = value.split('-').map(Number);
  if (parts.length !== 3) return false;
  const [y, m, d] = parts;
  if (!y || !m || !d) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

/** Reads the URL form `<periodId>` or `<from>..<to>`; null for anything else. */
export function parsePeriodParam(raw: string | null | undefined): PeriodPickerValue | null {
  if (!raw) return null;
  if (GUID.test(raw)) return { kind: 'period', periodId: raw };
  const match = DATE_RANGE.exec(raw);
  if (!match) return null;
  const from = match[1]!;
  const to = match[2]!;
  if (!isValidIsoDate(from) || !isValidIsoDate(to) || from > to) return null;
  return { kind: 'range', from, to };
}

/** The URL form of a value. */
export function periodParamOf(value: PeriodPickerValue): string {
  return value.kind === 'period' ? value.periodId : `${value.from}..${value.to}`;
}
