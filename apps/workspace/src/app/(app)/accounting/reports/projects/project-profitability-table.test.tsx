import type { ProjectProfitabilityDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ProjectProfitabilityTable } from './project-profitability-table';

const REPORT: ProjectProfitabilityDto = {
  from: '2026-07-01',
  to: '2026-07-31',
  booksState: 'trial',
  unpostedEvents: 0,
  reviewed: false,
  timesheetCostVisible: true,
  rows: [
    {
      projectId: '11111111-1111-4111-8111-111111111111',
      projectName: 'Field installation',
      revenueNpr: '1000.00',
      directCostNpr: '400.00',
      marginNpr: '600.00',
      marginPct: '60.00',
      timesheetCost: [
        { currency: 'NPR', amount: '1200.00' },
        { currency: 'USD', amount: '15.00' },
      ],
    },
    {
      projectId: '33333333-3333-4333-8333-333333333333',
      projectName: 'No revenue',
      revenueNpr: '0.00',
      directCostNpr: '50.00',
      marginNpr: '-50.00',
      marginPct: null,
      timesheetCost: [],
    },
  ],
  totalRevenueNpr: '1000.00',
  totalDirectCostNpr: '450.00',
  totalMarginNpr: '550.00',
};

function render(report: ProjectProfitabilityDto) {
  return renderToStaticMarkup(<ProjectProfitabilityTable report={report} />);
}

describe('ProjectProfitabilityTable', () => {
  it('shows the memo column when visible, dashes for null margin percent, and totals', () => {
    const html = render(REPORT);

    expect(html).toContain('Timesheet cost (memo)');
    expect(html).toContain('NPR');
    expect(html).toContain('USD');
    expect(html).toContain('Total');
    expect(html).toMatch(/>\s*-\s*<\/td>/);
  });

  it('omits the memo column when the caller cannot see timesheet cost', () => {
    const hiddenReport: ProjectProfitabilityDto = {
      ...REPORT,
      timesheetCostVisible: false,
      rows: REPORT.rows.map((row) => ({ ...row, timesheetCost: null })),
    };

    expect(render(hiddenReport)).not.toContain('Timesheet cost (memo)');
  });
});
