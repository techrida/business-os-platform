// The retention cut-off date (P7 unit H05, spec section 8c).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/people-retention/retention.rules.test.ts
import { describe, expect, it } from 'vitest';

import { retentionCutOff } from './retention.rules';

describe('retentionCutOff', () => {
  it("R1 the cut-off is the run day minus the months, clamped to the month's last day", () => {
    expect(retentionCutOff('2026-12-05', 1)).toBe('2026-11-05');
    expect(retentionCutOff('2026-03-31', 1)).toBe('2026-02-28');
    expect(retentionCutOff('2028-03-31', 1)).toBe('2028-02-29');
    expect(retentionCutOff('2026-01-15', 13)).toBe('2024-12-15');
    expect(retentionCutOff('2026-12-05', 600)).toBe('1976-12-05');
  });

  it('R2 rejects nothing it is given: 1 and 600 months both work', () => {
    expect(() => retentionCutOff('2026-12-05', 1)).not.toThrow();
    expect(() => retentionCutOff('2026-12-05', 600)).not.toThrow();
  });
});
