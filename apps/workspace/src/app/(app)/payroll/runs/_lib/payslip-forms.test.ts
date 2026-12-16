// Unit tests of the payslip publish and unpublish form parsers (P7 unit F31; test W3).
// Run with: pnpm --filter @bos/workspace exec vitest run 'src/app/(app)/payroll/runs/_lib/payslip-forms.test.ts'
import { describe, expect, it } from 'vitest';

import { parsePublishForm, parseUnpublishForm } from './payslip-forms';

const RUN = '22222222-2222-4222-8222-222222222222';

function base(): FormData {
  const form = new FormData();
  form.set('id', RUN);
  form.set('expectedVersion', '3');
  form.set('idempotency-key', 'key-1');
  return form;
}

describe('payslip forms (F31)', () => {
  it('W3 parses the publish and unpublish forms', () => {
    const on = base();
    on.set('notify', 'on');
    const publishOn = parsePublishForm(on);
    expect(publishOn.ok).toBe(true);
    if (publishOn.ok) {
      expect(publishOn.id).toBe(RUN);
      expect(publishOn.key).toBe('key-1');
      expect(publishOn.body).toEqual({ expectedVersion: 3, notify: true });
    }

    const off = base();
    const publishOff = parsePublishForm(off);
    expect(publishOff.ok).toBe(true);
    if (publishOff.ok) expect(publishOff.body.notify).toBe(false);

    const noReason = base();
    const missing = parseUnpublishForm(noReason);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.reason).toBe('Give a reason of up to 500 characters.');

    const longReason = base();
    longReason.set('reason', 'x'.repeat(501));
    const long = parseUnpublishForm(longReason);
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.errors.reason).toBe('Give a reason of up to 500 characters.');

    const good = base();
    good.set('reason', 'Wrong month');
    const valid = parseUnpublishForm(good);
    expect(valid.ok).toBe(true);
    if (valid.ok) expect(valid.body).toEqual({ expectedVersion: 3, reason: 'Wrong month' });
  });
});
