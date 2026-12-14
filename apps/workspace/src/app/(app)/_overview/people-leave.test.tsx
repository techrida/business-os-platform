import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getLeaveOverview: vi.fn() }));
vi.mock('@/lib/api-leave', () => api);
vi.mock('@/components/ui/stat-card', () => ({
  StatCard: ({ label, value }: { label: string; value: number }) => (
    <div>
      {label}: {value}
    </div>
  ),
}));

const { OnLeaveTodayCard, TeamLeaveCard } = await import('./people-leave');
const props = { session: { accessToken: 't' } as never, can: () => true };
const render = async (node: Promise<ReactNode>) =>
  renderToStaticMarkup((await node) as ReactElement);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('leave Overview figures (O1)', () => {
  it('shows each figure only when the API gives it', async () => {
    api.getLeaveOverview.mockResolvedValue({ onLeaveToday: 2, teamLeaveNext14Days: null });
    expect(await render(OnLeaveTodayCard(props))).toContain('People on leave today: 2');
    expect(await render(TeamLeaveCard(props))).toBe('');

    api.getLeaveOverview.mockRejectedValue(new Error('unavailable'));
    expect(await render(OnLeaveTodayCard(props))).toBe('');
    expect(await render(TeamLeaveCard(props))).toBe('');
  });
});
