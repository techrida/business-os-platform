/** 'YYYY-MM-DDTHH:mm' in Kathmandu time (DateTimePicker's value) to an ISO instant with offset; '' gives null. */
export function kathmanduLocalToIso(value: string): string | null {
  return value === '' ? null : `${value}:00+05:45`;
}

/** An ISO instant to 'YYYY-MM-DDTHH:mm' in Kathmandu time; null gives ''. */
export function isoToKathmanduLocal(iso: string | null): string {
  if (iso === null) return '';
  return new Date(new Date(iso).getTime() + 345 * 60_000).toISOString().slice(0, 16);
}

/** 'HH:mm' in Kathmandu time, or the text 'Not given' for null. */
export function kathmanduTimeText(iso: string | null): string {
  return iso === null ? 'Not given' : isoToKathmanduLocal(iso).slice(11, 16);
}
