import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { DepreciationSchedule } from './depreciation-schedule';

const id = '11111111-1111-4111-8111-111111111111';

describe('asset depreciation schedule', () => {
  it('shows posted and projected months and residual value', () => {
    const html = renderToStaticMarkup(
      <DepreciationSchedule
        numberSystems={undefined as never}
        schedule={{
          assetId: id,
          residualNpr: '6000.00',
          posted: [
            {
              runId: id,
              periodName: 'Shrawan 2083',
              endDate: '2026-08-16',
              status: 'posted',
              amountNpr: '4500.00',
              closingNbvNpr: '10500.00',
            },
            {
              runId: `${id.slice(0, 35)}2`,
              periodName: 'Bhadau 2083',
              endDate: '2026-09-16',
              status: 'posted',
              amountNpr: '4500.00',
              closingNbvNpr: '6000.00',
            },
          ],
          projected: [
            { monthNo: 1, amountNpr: '100.00', closingNbvNpr: '5900.00' },
            { monthNo: 2, amountNpr: '100.00', closingNbvNpr: '5800.00' },
            { monthNo: 3, amountNpr: '100.00', closingNbvNpr: '5700.00' },
          ],
        }}
      />,
    );
    expect(html).toContain('Depreciation schedule');
    expect(html).toContain('Next 12 months');
    expect(html).toContain('Residual value');
    expect(html).toContain('Shrawan 2083');
    expect(html).toContain('4,500.00');
  });
});
