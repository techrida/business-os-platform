import { describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import { visibleOverviewCards } from './cards';
import { OverviewSlotCards } from './slot-cards';

vi.mock('./cards', () => ({ visibleOverviewCards: vi.fn(() => []) }));

const session = { id: 'session-1', roles: ['founder'] } as unknown as Session;
const can = (permission: string) => permission === 'x';

describe('OverviewSlotCards', () => {
  it('renders nothing when no card is visible', () => {
    expect(OverviewSlotCards({ slot: 'recent', session, can })).toBeNull();
  });

  it('renders each visible card with the session and can', () => {
    const A = () => Promise.resolve(null);
    const B = () => Promise.resolve(null);
    vi.mocked(visibleOverviewCards).mockReturnValueOnce([
      { id: 'platform.a', slot: 'needs-you', order: 10, permission: null, Card: A },
      { id: 'platform.b', slot: 'needs-you', order: 20, permission: null, Card: B },
    ]);
    const element = OverviewSlotCards({ slot: 'needs-you', session, can });
    expect(visibleOverviewCards).toHaveBeenCalledWith('needs-you', can);
    expect(element?.type).toBe('div');
    const props = element?.props as {
      'data-overview-slot': string;
      children: { type: unknown; props: unknown }[];
    };
    expect(props['data-overview-slot']).toBe('needs-you');
    const children = props.children;
    expect(children).toHaveLength(2);
    expect(children.map((child) => child.type)).toEqual([A, B]);
    for (const child of children) expect(child.props).toEqual({ session, can });
  });
});
