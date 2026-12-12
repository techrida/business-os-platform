// Unit tests of the payables view helpers (P7 unit F12, test W7): one message per selection problem, in the order the
// due list shows them, and the default statement period.
import { randomUUID } from 'node:crypto';

import type { PayablesDueRowDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { defaultStatementPeriod, selectionProblem } from './payables-aging';

const VENDOR_A = '11111111-1111-4111-8111-111111111111';
const VENDOR_B = '22222222-2222-4222-8222-222222222222';

const row = (over: Partial<PayablesDueRowDto> = {}): PayablesDueRowDto => ({
  openItemId: randomUUID(),
  billId: randomUUID(),
  billNumber: 'BILL-1',
  vendor: { id: VENDOR_A, name: 'A Co' },
  dueDate: '2026-11-20',
  currency: 'NPR',
  outstanding: '600.00',
  requested: '200.00',
  payable: '400.00',
  projectId: null,
  onHold: false,
  ...over,
});

describe('selectionProblem', () => {
  it('W7 selectionProblem gives each reason in order', () => {
    expect(selectionProblem([])).toBe('Choose at least one bill.');
    expect(selectionProblem(Array.from({ length: 201 }, () => row()))).toBe(
      'Choose at most 200 bills.',
    );
    expect(selectionProblem([row(), row({ vendor: { id: VENDOR_B, name: 'B Co' } })])).toBe(
      'Choose bills of one vendor in one currency.',
    );
    expect(selectionProblem([row(), row({ currency: 'INR' })])).toBe(
      'Choose bills of one vendor in one currency.',
    );
    expect(selectionProblem([row({ onHold: true })])).toBe(
      'This vendor has no verified bank account, so its bills cannot be requested yet.',
    );
    expect(selectionProblem([row({ payable: '0.00' })])).toBe(
      'A chosen bill is already fully requested.',
    );
    expect(selectionProblem([row(), row()])).toBeNull();
    expect(defaultStatementPeriod('2026-12-05')).toEqual({
      from: '2026-09-06',
      to: '2026-12-05',
    });
  });
});
