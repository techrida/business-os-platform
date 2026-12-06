import type { ApprovalFact } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { initialTryItValues } from './try-it';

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
});
