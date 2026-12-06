import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/people/calendar',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  listWeekendRules: vi.fn(),
  getHolidayYear: vi.fn(),
  getCalendarDays: vi.fn(),
}));
vi.mock('@/lib/api-work-calendar', () => ({
  ...api,
  getWorkingDays: vi.fn(),
  putWeekendRule: vi.fn(),
  createHoliday: vi.fn(),
  updateHoliday: vi.fn(),
  deleteHoliday: vi.fn(),
  publishHolidayYear: vi.fn(),
}));

const { default: CalendarSettingsPage } = await import('./page');

const render = async (
  searchParams: { year?: string; month?: string } = { year: '2083', month: '8' },
) =>
  renderToStaticMarkup(
    (await CalendarSettingsPage({ searchParams: Promise.resolve(searchParams) })) as ReactElement,
  );
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const rule = {
  id: '00000000-0000-4000-8000-000000000011',
  calendarId: '00000000-0000-4000-8000-000000000012',
  effectiveFrom: '2000-01-01',
  effectiveTo: null,
  weekendDays: [6],
  halfDays: [],
  confirmedAt: '2026-12-01T00:00:00.000Z',
  createdBy: null,
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  confirmed: true,
};
const holiday = {
  id: '00000000-0000-4000-8000-000000000013',
  calendarId: rule.calendarId,
  holidayDate: '2026-12-08',
  name: 'Test Holiday',
  nameNp: null,
  kind: 'public',
  audience: 'all',
  halfDay: false,
  bsYear: 2083,
  createdBy: '00000000-0000-4000-8000-000000000014',
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  bs: '2083-08-22',
};
const draft = (holidays: unknown[]) => ({
  bsYear: 2083,
  status: 'draft',
  revision: 0,
  publishedAt: null,
  holidays,
});

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
  api.listWeekendRules.mockResolvedValue([rule]);
  api.getHolidayYear.mockResolvedValue(draft([holiday]));
  api.getCalendarDays.mockResolvedValue([
    {
      date: '2026-12-08',
      bs: '2083-08-22',
      kind: 'holiday',
      holidayName: 'Test Holiday',
      published: false,
    },
  ]);
});

describe('Settings > People > Calendar and holidays', () => {
  it("the page shows the title, the year's holidays and the publish button", async () => {
    const text = visible(await render());
    expect(text).toContain('Calendar and holidays');
    expect(text).toContain('Holidays 2083');
    expect(text).toContain('Draft');
    expect(text).toContain('Test Holiday');
    expect(text).toContain('2083-08-22');
    expect(text).toContain('2026-12-08');
    expect(text).toContain('Publish year');
    expect(text).not.toContain('Default, please confirm');
    expect(guard.requireSection).toHaveBeenCalledWith('people.calendar');
  });

  it('an unconfirmed weekend says Default, please confirm', async () => {
    api.listWeekendRules.mockResolvedValue([]);
    const text = visible(await render());
    expect(text).toContain('Default, please confirm');
    expect(text).toContain('A company choice, not a legal statement.');
  });

  it('an empty year shows the empty state; a failing section shows its error alone', async () => {
    api.getHolidayYear.mockResolvedValue(draft([]));
    expect(visible(await render())).toContain('No holidays in 2083 yet');

    api.getHolidayYear.mockRejectedValue(
      new ApiError(403, 'GET /v1/work-calendar/holidays failed with 403', undefined),
    );
    const html = await render();
    expect(visible(html)).toContain('view holidays');
    expect(html).toContain('aria-label="Weekend days"');
    expect(visible(html)).not.toContain('No holidays in 2083 yet');
  });
});
