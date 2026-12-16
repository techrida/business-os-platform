import type { PerformanceReviewListItemDto } from '@bos/contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ReviewList } from './review-list';

const REVIEW = '00000000-0000-4000-8000-0000000000d1';
const CYCLE = '00000000-0000-4000-8000-0000000000c1';
const EMP = '00000000-0000-4000-8000-0000000000e1';
const MGR = '00000000-0000-4000-8000-0000000000e2';

const item: PerformanceReviewListItemDto = {
  id: REVIEW,
  cycleId: CYCLE,
  cycleName: 'Annual review 2026',
  employee: { id: EMP, employeeNo: 'E-001', displayName: 'Anita Break', userId: null },
  manager: { id: MGR, employeeNo: 'E-002', displayName: 'Bikash Manager', userId: null },
  status: 'not_started',
  dueOn: null,
  myTurn: true,
};

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('ReviewList', () => {
  it('G3 the review list shows labels, my turn and the empty state', () => {
    const html = renderToStaticMarkup(
      <ReviewList items={[item]} caption="My reviews" emptyTitle="No reviews yet" />,
    );
    const text = visible(html);
    expect(text).toContain('Not started');
    expect(text).toContain('Your turn');
    expect(html).toContain(`href="/performance/reviews/${REVIEW}"`);
    expect(text).toContain('Anita Break');
    expect(text).toContain('Bikash Manager');
    expect(text).toContain('Open');

    const empty = renderToStaticMarkup(
      <ReviewList
        items={[]}
        caption="My reviews"
        emptyTitle="No reviews yet"
        emptyText="Your reviews appear here later."
      />,
    );
    expect(visible(empty)).toContain('No reviews yet');
    expect(visible(empty)).toContain('Your reviews appear here later.');
  });
});
