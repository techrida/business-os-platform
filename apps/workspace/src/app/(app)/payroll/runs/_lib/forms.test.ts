// Unit tests of the payroll run form parsers (P7 unit F30; test W1).
// Run with: pnpm --filter @bos/workspace exec vitest run 'src/app/(app)/payroll/runs/_lib/forms.test.ts'
import { describe, expect, it } from 'vitest';

import { parseCreateRunForm, parseReasonForm } from './forms';

const PERIOD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';

describe('payroll run forms (F30)', () => {
  it('W1 parses the run forms', () => {
    const create = new FormData();
    create.set('fiscalPeriodId', PERIOD);
    create.set('kind', 'regular');
    create.set('isTrial', 'on');
    const withTrial = parseCreateRunForm(create);
    expect(withTrial.ok).toBe(true);
    if (withTrial.ok)
      expect(withTrial.data).toEqual({ fiscalPeriodId: PERIOD, kind: 'regular', isTrial: true });

    const noTrial = new FormData();
    noTrial.set('fiscalPeriodId', PERIOD);
    noTrial.set('kind', 'off_cycle');
    const plain = parseCreateRunForm(noTrial);
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(plain.data.isTrial).toBe(false);

    const badKind = new FormData();
    badKind.set('fiscalPeriodId', PERIOD);
    badKind.set('kind', 'monthly');
    const unknown = parseCreateRunForm(badKind);
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.errors.kind).toBe('Choose the kind of run.');

    const longReason = new FormData();
    longReason.set('id', RUN);
    longReason.set('expectedVersion', '1');
    longReason.set('reason', 'x'.repeat(501));
    const refused = parseReasonForm(longReason);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.errors.reason).toBe('Give a reason of up to 500 characters.');
  });
});
