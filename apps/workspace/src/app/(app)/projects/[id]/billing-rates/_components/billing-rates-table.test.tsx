// @vitest-environment jsdom
// A project's billing rates table (P7 C22): the empty state, the columns, and End rate only on an open rate.
import type { BillingRateDto } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { BillingRatesTable } from './billing-rates-table';

vi.mock('../actions', () => ({ endBillingRateAction: vi.fn() }));

const PROJECT = 'b54eb755-7184-4a7e-9331-865a54d024c1';

const rate = (over: Partial<BillingRateDto>): BillingRateDto => ({
  id: 'a54eb755-7184-4a7e-9331-865a54d024c1',
  userId: null,
  personName: null,
  roleLabel: null,
  currency: 'NPR',
  hourlyRate: '1500.000000',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  endReason: null,
  version: 1,
  ...over,
});

const render = (rates: BillingRateDto[]) => {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    <BillingRatesTable projectId={PROJECT} rates={rates} numberSystems={DEFAULT_NUMBER_SYSTEMS} />,
  );
  return container;
};

describe('BillingRatesTable', () => {
  it('U7 shows the empty state', () => {
    expect(render([]).textContent).toBe('No billing rates yet. Time is billed at the rate card.');
  });

  it('U8 shows the columns and End rate only on an open rate', () => {
    const table = render([
      rate({}),
      rate({
        id: 'c54eb755-7184-4a7e-9331-865a54d024c1',
        userId: 'd54eb755-7184-4a7e-9331-865a54d024c1',
        personName: 'Asha',
        roleLabel: 'Engineer',
        effectiveTo: '2026-03-31',
        endReason: 'Rate review',
        version: 2,
      }),
    ]);
    const headers = Array.from(table.querySelectorAll('th')).map((th) => th.textContent?.trim());
    expect(headers.slice(0, 5)).toEqual([
      'Person or role',
      'Currency',
      'Hourly rate',
      'From',
      'To',
    ]);
    const endButtons = Array.from(table.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'End rate',
    );
    expect(endButtons).toHaveLength(1);
    expect(table.textContent).toContain('Anyone on the project');
    expect(table.textContent).toContain('Asha · Engineer');
  });
});
