import { describe, expect, it } from 'vitest';

import { postedEmailRowIndexes, rawEmailRows } from './email-rows';

const formData = (entries: [string, string][]) => {
  const form = new FormData();
  for (const [key, value] of entries) form.append(key, value);
  return form;
};

const row = (i: number, email: string, label = '', isPrimary = 'false') =>
  [
    [`emails.${i}.email`, email],
    [`emails.${i}.label`, label],
    [`emails.${i}.isPrimary`, isPrimary],
  ] as [string, string][];

describe('rawEmailRows', () => {
  it('reads each row with an address, trimmed and otherwise as posted, and leaves blank rows out', () => {
    const form = formData([
      ...row(0, ' Sita@Example.com ', ' work ', 'true'),
      ...row(1, '   '),
      ...row(2, 'sita@example.com', 'billing'),
    ]);
    expect(rawEmailRows(form, 'emails')).toEqual([
      { row: 0, email: 'Sita@Example.com', label: 'work', isPrimary: true },
      { row: 2, email: 'sita@example.com', label: 'billing', isPrimary: false },
    ]);
  });

  it('does not move the primary flag when it sits on a blank row', () => {
    const form = formData([
      ...row(0, '', 'personal', 'true'),
      ...row(1, 'sita@example.com', 'work'),
    ]);
    expect(rawEmailRows(form, 'emails')).toEqual([
      { row: 1, email: 'sita@example.com', label: 'work', isPrimary: false },
    ]);
  });

  it('stops at the first row with no email field, and at the limit', () => {
    const gap = formData([...row(0, 'sita@example.com'), ...row(2, 'billing@example.com')]);
    expect(rawEmailRows(gap, 'emails').map((r) => r.row)).toEqual([0]);

    const many = formData(
      Array.from({ length: 7 }, (_, i) => row(i, `person${i}@example.com`)).flat(),
    );
    expect(rawEmailRows(many, 'emails', { limit: 5 })).toHaveLength(5);
    expect(rawEmailRows(many, 'emails')).toHaveLength(7);
  });

  it('reads only the rows it is given, skipping one with no address', () => {
    const gap = formData([
      ['emails.0.label', 'work'],
      ...row(2, 'sita@example.com', 'personal'),
      ...row(5, 'billing@example.com', 'billing'),
    ]);
    expect(postedEmailRowIndexes(gap, 'emails')).toEqual([0, 2, 5]);
    expect(rawEmailRows(gap, 'emails', { rows: postedEmailRowIndexes(gap, 'emails') })).toEqual([
      { row: 2, email: 'sita@example.com', label: 'personal', isPrimary: false },
      { row: 5, email: 'billing@example.com', label: 'billing', isPrimary: false },
    ]);
  });

  it('finds row positions only under its own name', () => {
    const form = formData([
      ...row(1, 'sita@example.com'),
      ['contactEmails.0.email', 'other@example.com'],
      ['emails.3.other', 'x'],
      ['emails.x.email', 'x'],
    ]);
    expect(postedEmailRowIndexes(form, 'emails')).toEqual([1]);
  });

  it('reads a plain object with only get', () => {
    const entries: Record<string, string> = Object.fromEntries(
      row(0, 'sita@example.com', 'billing', 'true'),
    );
    const form = { get: (name: string) => entries[name] ?? null };
    expect(rawEmailRows(form, 'emails')).toEqual([
      { row: 0, email: 'sita@example.com', label: 'billing', isPrimary: true },
    ]);
  });

  it('skips an address that is not text', () => {
    const form = new FormData();
    form.append('emails.0.email', new Blob(['x']), 'x.txt');
    for (const [key, value] of row(1, 'sita@example.com')) form.append(key, value);
    expect(rawEmailRows(form, 'emails').map((r) => r.row)).toEqual([1]);
  });
});
