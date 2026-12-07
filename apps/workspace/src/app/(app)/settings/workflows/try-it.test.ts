import type { ApprovalFact } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { approversText, initialTryItValues, tryItPayload } from './try-it';

const FACTS: ApprovalFact[] = [
  { key: 'amountNpr', label: 'Total amount (NPR)', kind: 'money' },
  { key: 'poMatched', label: 'Matched to a purchase order', kind: 'boolean' },
  {
    key: 'band',
    label: 'Band',
    kind: 'choice',
    options: [
      { value: 'none', label: 'None' },
      { value: 'management', label: 'Management' },
      { value: 'founder', label: 'Founder' },
    ],
  },
  { key: 'projectManagerUserId', label: 'Project manager', kind: 'user' },
];

describe('Try it helpers', () => {
  it('starts every value empty, a yes-or-no at No and a choice at its first option', () => {
    expect(initialTryItValues(FACTS)).toEqual({ amountNpr: '', poMatched: 'false', band: 'none' });
  });

  it('builds the facts the preview needs and names the empty ones', () => {
    expect(
      tryItPayload(FACTS, { amountNpr: ' 5000 ', poMatched: 'true', band: 'founder' }),
    ).toEqual({
      ok: true,
      facts: { amountNpr: '5000', poMatched: true, band: 'founder' },
    });
    expect(tryItPayload(FACTS, { amountNpr: '', poMatched: 'false', band: 'none' })).toEqual({
      ok: false,
      missing: ['amountNpr'],
    });
  });

  it.each([
    [[], 'No one'],
    [['u1', 'u2'], 'Mina, Ravi'],
    [['u1', 'x'], 'Mina and 1 other person'],
    [['x', 'y'], '2 people whose names you cannot see'],
  ])('names approvers it knows and counts the rest: %j', (ids, expected) => {
    expect(approversText(ids, { u1: 'Mina', u2: 'Ravi' })).toBe(expected);
  });
});
