// The People privacy matrix helper (P7 unit H05, tests M1 and M2): row checks and the viewers' grants.
// Run: pnpm --filter @bos/api exec vitest run src/test/people-privacy-matrix.test.ts
import { describe, expect, it } from 'vitest';

import { definePrivacyRows, privacyGrants, type PrivacyMatrixRow } from './people-privacy-matrix';

const probe: PrivacyMatrixRow<never>['probe'] = () => Promise.resolve('sees');

describe('privacy matrix helper', () => {
  it('M1 definePrivacyRows refuses duplicates, empty expectations and unknown viewers', () => {
    const row = { data: 'Personal data', expect: { hr: 'sees' as const }, probe };
    expect(definePrivacyRows([row])).toEqual([row]);
    expect(() => definePrivacyRows([row, { ...row }])).toThrow(
      'privacy row listed twice: Personal data',
    );
    expect(() => definePrivacyRows([{ ...row, expect: {} }])).toThrow(
      'privacy row has no expectation: Personal data',
    );
    expect(() =>
      definePrivacyRows([
        { ...row, expect: { auditor: 'sees' } as PrivacyMatrixRow<never>['expect'] },
      ]),
    ).toThrow('unknown viewer auditor in Personal data');
  });

  it('M2 privacyGrants merges the role defaults with the proposed People grants', () => {
    expect(privacyGrants('hr').get('employee.personal.read')).toBe('all');
    expect(privacyGrants('self').get('employee.personal.read')).toBe('own');
    expect(privacyGrants('accountant').get('employee.read')).toBe('own');
    expect(privacyGrants('management').get('employee.read')).toBe('all');
  });
});
