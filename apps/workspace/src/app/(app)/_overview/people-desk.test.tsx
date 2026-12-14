import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ listEmployees: vi.fn(), getPeopleGaps: vi.fn() }));
vi.mock('@/lib/api-employees', () => mocks);
vi.mock('server-only', () => ({}));

import { PEOPLE_OVERVIEW_CARDS } from './people';
import { PeopleDeskCard } from './people-desk';

describe('People desk card', () => {
  beforeEach(() => vi.clearAllMocks());
  it('shows joiners and gaps from successful reads and hides on failure', async () => {
    mocks.listEmployees.mockResolvedValue({ total: 2, items: [] });
    mocks.getPeopleGaps.mockResolvedValue({
      gaps: [
        { kind: 'no_manager', employee: null, detail: 'missing' },
        { kind: 'no_position', employee: null, detail: 'missing' },
        { kind: 'incomplete_record', employee: null, detail: 'missing' },
      ],
    });
    const html = renderToStaticMarkup(
      await PeopleDeskCard({ session: {} as never, can: () => true }),
    );
    expect(html).toContain('2 joining');
    expect(html).toContain('href="/people?status=onboarding"');
    expect(html).toContain('3 gaps to fix');
    expect(html).toContain('href="/people/gaps"');
    expect(
      PEOPLE_OVERVIEW_CARDS.some(
        (card) => card.id === 'people.people-desk' && card.permission === 'people.structure.manage',
      ),
    ).toBe(true);
    mocks.listEmployees.mockRejectedValue(new Error('failed'));
    expect(await PeopleDeskCard({ session: {} as never, can: () => true })).toBeNull();
  });
});
