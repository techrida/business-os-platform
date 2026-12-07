// The time budget card and billing mode badge on a sales order (P7 C22).
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { BillingModeBadge } from './billing-mode-badge';
import { TimeBudgetCard } from './time-budget-card';

describe('TimeBudgetCard', () => {
  it('U4 shows budget, billed and left', () => {
    const html = renderToStaticMarkup(
      <TimeBudgetCard
        budget={{ total: '100000.00', used: '30000.00', left: '70000.00' }}
        currency="NPR"
        numberSystems={DEFAULT_NUMBER_SYSTEMS}
      />,
    );
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Time budget');
    expect(text).toMatch(/Budget .*1,00,000\.00/);
    expect(text).toMatch(/Billed .*30,000\.00/);
    expect(text).toMatch(/Left .*70,000\.00/);
  });

  it('U5 the badge is hidden for a schedule order', () => {
    expect(renderToStaticMarkup(<BillingModeBadge mode="schedule" />)).toBe('');
    expect(renderToStaticMarkup(<BillingModeBadge mode="time_material" />)).toContain(
      'Time and materials',
    );
  });
});
