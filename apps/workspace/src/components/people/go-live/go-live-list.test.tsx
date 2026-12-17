import type { PeopleGoLiveDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { GO_LIVE_STATE_LABEL, GoLiveList } from './go-live-list';

const checklist: PeopleGoLiveDto = {
  ready: false,
  items: [
    {
      key: 'leave.year_open',
      label: 'Leave year',
      state: 'ok',
      blocksGoLive: true,
      href: '/settings/people/leave-types',
    },
    {
      key: 'calendar.weekend_rule',
      label: 'Weekend rule',
      state: 'empty',
      blocksGoLive: true,
      href: '/settings/people/calendar',
    },
    {
      key: 'expense.advance_settlement_days',
      label: 'Advance settlement days',
      state: 'not_confirmed',
      blocksGoLive: false,
      href: '/settings/people/expenses',
    },
  ],
};

describe('GoLiveList', () => {
  it('shows each row, its state, and readiness heading', () => {
    const html = renderToStaticMarkup(<GoLiveList checklist={checklist} />);
    expect(html).toContain('Not ready for real use');
    expect(html).toContain('Leave year');
    expect(html).toContain('Weekend rule');
    expect(html).toContain('Advance settlement days');
    expect(html).toContain('>Done</span>');
    expect(html).toContain('>Empty</span>');
    expect(html).toContain('>Not confirmed</span>');
    expect(html).toContain('Optional');
    expect(html.match(/>Open<\/a>/g)).toHaveLength(2);
    expect(html).toContain('href="/settings/people/calendar"');
    expect(html).toContain('href="/settings/people/expenses"');
    expect(GO_LIVE_STATE_LABEL).toEqual({
      empty: 'Empty',
      not_confirmed: 'Not confirmed',
      ok: 'Done',
    });
  });

  it('shows the adviser confirmation heading when ready', () => {
    const html = renderToStaticMarkup(<GoLiveList checklist={{ ...checklist, ready: true }} />);
    expect(html).toContain('Ready. An adviser must still confirm the values.');
  });
});
