import { describe, expect, it, vi } from 'vitest';

import { visibleOverviewCards } from './cards';

vi.mock('./platform', () => {
  const Card = () => Promise.resolve(null);
  return {
    PLATFORM_OVERVIEW_CARDS: [
      { id: 'platform.b', slot: 'needs-you', order: 20, permission: null, Card },
      { id: 'platform.a', slot: 'needs-you', order: 20, permission: 'x', Card },
      { id: 'platform.c', slot: 'needs-you', order: 10, permission: ['y', 'z'], Card },
      { id: 'platform.d', slot: 'recent', order: 10, permission: null, Card },
    ],
  };
});

// The People and Commercial lanes' cards load server-only API clients; this test is about ordering, so it pins
// those lanes empty (unit C05 adds the Commercial card).
vi.mock('./people', () => ({ PEOPLE_OVERVIEW_CARDS: [] }));
vi.mock('./commercial', () => ({ COMMERCIAL_OVERVIEW_CARDS: [] }));

const ids = (cards: readonly { id: string }[]) => cards.map((card) => card.id);

describe('visibleOverviewCards', () => {
  it('visible cards follow the slot, the permission and the order', () => {
    expect(ids(visibleOverviewCards('needs-you', (p) => p === 'z'))).toEqual([
      'platform.c',
      'platform.b',
    ]);
    expect(ids(visibleOverviewCards('needs-you', () => true))).toEqual([
      'finance.payments-to-confirm',
      'platform.c',
      'platform.a',
      'platform.b',
    ]);
    expect(visibleOverviewCards('your-day', () => true)).toEqual([]);
  });
});
