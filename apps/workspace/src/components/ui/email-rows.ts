/**
 * Reads the fields an `EmailListInput name={name}` posts (`<name>.<row>.email`, `.label`, `.isPrimary`) into plain
 * rows. Each form's parser maps these rows to its own shape: trimmed addresses, the known labels
 * (work | personal | billing | other), the primary fallback. Nothing here judges an email address.
 */

export interface EmailFormLike {
  get(name: string): unknown;
}

export interface RawEmailRow {
  /** The row's position in the list, for putting a refusal back on the right row. */
  row: number;
  /** As posted, trimmed; `''` when none was posted. */
  email: string;
  /** As posted, trimmed; `''` for no label. */
  label: string;
  isPrimary: boolean;
}

export interface RawEmailRowsOptions {
  rows?: Iterable<number>;
  limit?: number;
}

const ROW_FIELD = /^(\d+)\.(email|label|isPrimary)$/;

/** Every row position that posted any email field under `name`, ascending. */
export function postedEmailRowIndexes(form: { keys(): Iterable<string> }, name: string): number[] {
  const prefix = `${name}.`;
  const rows = new Set<number>();
  for (const key of form.keys()) {
    if (!key.startsWith(prefix)) continue;
    const match = ROW_FIELD.exec(key.slice(prefix.length));
    if (match) rows.add(Number(match[1]));
  }
  return [...rows].sort((a, b) => a - b);
}

/** The posted rows that hold an email, in row order. A row whose email is blank is left out. */
export function rawEmailRows(
  form: EmailFormLike,
  name: string,
  options: RawEmailRowsOptions = {},
): RawEmailRow[] {
  const text = (row: number, part: string): string => {
    const value = form.get(`${name}.${row}.${part}`);
    return typeof value === 'string' ? value.trim() : '';
  };
  const out: RawEmailRow[] = [];
  const read = (row: number) => {
    const email = text(row, 'email');
    if (email === '') return;
    out.push({
      row,
      email,
      label: text(row, 'label'),
      isPrimary: text(row, 'isPrimary') === 'true',
    });
  };
  if (options.rows !== undefined) {
    for (const row of options.rows) read(row);
    return out;
  }
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  for (let row = 0; row < limit; row += 1) {
    const posted = form.get(`${name}.${row}.email`);
    if (posted === null || posted === undefined) break;
    read(row);
  }
  return out;
}
