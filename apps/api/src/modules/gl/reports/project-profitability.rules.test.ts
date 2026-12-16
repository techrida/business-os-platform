import { describe, expect, it } from 'vitest';

import { marginPct, profitabilityRow } from './project-profitability.rules';

describe('project profitability rules', () => {
  it('marginPct rounds half up and is null without revenue', () => {
    expect(marginPct('1000.00', '666.67')).toBe('66.67');
    expect(marginPct('0.00', '-50.00')).toBeNull();
    expect(marginPct('300.00', '-100.00')).toBe('-33.33');
    expect(marginPct('200.00', '2.01')).toBe('1.01');
  });

  it('profitabilityRow computes the margin', () => {
    expect(
      profitabilityRow({
        projectId: 'project-1',
        projectName: 'Project One',
        revenue: '1000.00',
        cost: '333.33',
      }),
    ).toEqual({
      projectId: 'project-1',
      projectName: 'Project One',
      revenueNpr: '1000.00',
      directCostNpr: '333.33',
      marginNpr: '666.67',
      marginPct: '66.67',
    });
  });
});
