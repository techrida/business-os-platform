import type { ApprovalFact } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { initialTryItValues, tryItPayload } from './try-it';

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
});
