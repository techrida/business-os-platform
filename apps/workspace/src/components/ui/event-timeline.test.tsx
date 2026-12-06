import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { EventTimeline } from './event-timeline';

// The shared event timeline (X-S02, plan ruling 12): a record's events, newest first, for every lane's record page.

const text = (html: string) => html.replace(/<[^>]*>/g, ' ');

describe('EventTimeline', () => {
  it('lists events in the given order with time, actor and title', () => {
    const html = renderToStaticMarkup(
      <EventTimeline
        label="History of this invoice"
        events={[
          {
            key: 'b',
            at: '2026-11-20T04:00:00.000Z',
            actor: 'Dev Founder',
            title: 'Approved',
            tone: 'done',
          },
          {
            key: 'a',
            at: '2026-11-19T04:00:00.000Z',
            actor: null,
            title: 'Submitted',
            href: '/memos/1',
          },
        ]}
      />,
    );
    expect(html).toMatch(/^<ol[^>]*aria-label="History of this invoice"/);
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html.indexOf('Approved')).toBeLessThan(html.indexOf('Submitted'));
    expect(text(html)).toContain('Dev Founder');
    expect(text(html)).toContain('System');
    expect(html).toContain('<time dateTime="2026-11-20T04:00:00.000Z">');
    expect(html).toContain('<a href="/memos/1">Submitted</a>');
  });

  it('shows the empty text and no list when there are no events', () => {
    const html = renderToStaticMarkup(<EventTimeline label="History" events={[]} />);
    expect(html).toContain('Nothing recorded yet.');
    expect(html).not.toContain('<ol');
    expect(
      renderToStaticMarkup(<EventTimeline label="History" events={[]} emptyText="No punches" />),
    ).toContain('No punches');
  });

  it('shows the detail line only when given', () => {
    const base = { key: 'a', at: '2026-11-19T04:00:00.000Z', actor: 'Asha', title: 'Commented' };
    const withDetail = renderToStaticMarkup(
      <EventTimeline label="History" events={[{ ...base, detail: 'Looks fine' }]} />,
    );
    expect(text(withDetail)).toContain('Looks fine');
    expect(withDetail).toMatch(/class="[^"]*detail/);
    const without = renderToStaticMarkup(<EventTimeline label="History" events={[base]} />);
    expect(without).not.toMatch(/class="[^"]*detail/);
  });
});
