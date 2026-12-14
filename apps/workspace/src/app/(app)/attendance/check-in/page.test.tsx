import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getGrants: vi.fn(),
  getAttendanceToday: vi.fn(),
  notFound: vi.fn(),
  screen: vi.fn(),
}));
vi.mock('next/navigation', () => ({ notFound: mocks.notFound }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/grants', () => ({
  getGrants: mocks.getGrants,
  hasGrant: (grants: ReadonlyMap<string, string>, permission: string) => grants.has(permission),
}));
vi.mock('@/lib/api-attendance-checkins', () => ({ getAttendanceToday: mocks.getAttendanceToday }));
vi.mock('@/components/people/attendance/check-in-screen', () => ({
  CheckInScreen: (props: { today: { state: string } }) => {
    mocks.screen(props);
    return <div>Check-in screen: {props.today.state}</div>;
  },
}));

const { default: CheckInPage } = await import('./page');
const session = { accessToken: 'token', orgKind: 'staff' };
const today = {
  workDate: '2026-12-14',
  state: 'checked_in' as const,
  lastCheckin: null,
  consent: {
    enabled: true,
    consentVersion: 1,
    text: 'Terms',
    textSha256: 'a'.repeat(64),
    accepted: true,
    acceptedAt: '2026-12-14T03:15:00.000Z',
  },
  policy: { photoRequired: true, locationRequired: true },
  collectsPhoto: true,
  collectsLocation: true,
};
const errorBody = (code: string, message: string) => ({
  error: { code, message, correlationId: 'test-correlation' },
});
const render = async () => renderToStaticMarkup(await CheckInPage());

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue(session);
  mocks.getGrants.mockResolvedValue(new Map([['attendance.checkin', 'own']]));
  mocks.notFound.mockImplementation(() => {
    throw new Error('NEXT_NOT_FOUND');
  });
  mocks.getAttendanceToday.mockResolvedValue(today);
});

describe('check-in page', () => {
  it('PG1 shows the off state, the no-record state and the screen', async () => {
    mocks.getAttendanceToday.mockResolvedValueOnce({
      ...today,
      consent: { ...today.consent, enabled: false, consentVersion: null, text: null },
    });
    let html = await render();
    expect(html).toContain('Web check-in is not set up');
    expect(html).toContain('Ask HR to add the consent text.');

    mocks.getAttendanceToday.mockRejectedValueOnce(
      new ApiError(
        409,
        'no employee',
        errorBody(
          'no_employee_record',
          'There is no employee record for you in this company. Ask HR.',
        ),
      ),
    );
    html = await render();
    expect(html).toContain('No employee record');
    expect(html).toContain('There is no employee record for you in this company. Ask HR.');

    html = await render();
    expect(html).toContain('Check-in screen: checked_in');
    expect(mocks.screen).toHaveBeenCalledWith({ today });

    mocks.getGrants.mockResolvedValueOnce(new Map());
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mocks.notFound).toHaveBeenCalledOnce();
    expect(mocks.getAttendanceToday).toHaveBeenCalledTimes(3);
  });
});
