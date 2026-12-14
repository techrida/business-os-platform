// @vitest-environment jsdom
import type { AttendanceCheckinDto, AttendanceTodayDto } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({
  acceptConsentAction: vi.fn(),
  checkInAction: vi.fn(),
  withdrawConsentAction: vi.fn(),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('@/app/(app)/attendance/check-in/actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const { CheckInScreen } = await import('./check-in-screen');
const { LOCATION_REQUIRED } = await import('../labels/attendance-checkins');

const id = '11111111-1111-4111-8111-111111111111';
const hash = 'a'.repeat(64);
const checkin: AttendanceCheckinDto = {
  id,
  employeeId: '22222222-2222-4222-8222-222222222222',
  direction: 'in',
  serverTime: '2026-12-14T03:15:00.000Z',
  workDate: '2026-12-14',
  workMode: 'office',
  locationStatus: 'not_collected',
  photoStatus: 'not_collected',
  note: null,
};

function today(overrides: Partial<AttendanceTodayDto> = {}): AttendanceTodayDto {
  return {
    workDate: '2026-12-14',
    state: 'not_checked_in',
    lastCheckin: null,
    consent: {
      enabled: true,
      consentVersion: 1,
      text: 'Check-in terms, shown as plain text.',
      textSha256: hash,
      accepted: true,
      acceptedAt: '2026-12-14T03:00:00.000Z',
    },
    policy: { photoRequired: true, locationRequired: false },
    collectsPhoto: false,
    collectsLocation: false,
    ...overrides,
  };
}

async function activate(element: Element | null): Promise<void> {
  if (!(element instanceof HTMLButtonElement)) throw new Error('Missing button');
  await act(async () => {
    element.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function button(container: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    [...container.querySelectorAll('button')].find((candidate) =>
      candidate.textContent?.includes(label),
    ) ?? null
  );
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  actions.acceptConsentAction.mockResolvedValue({ status: 'ok', message: 'Thank you.' });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('web check-in components', () => {
  it('G1 before consent the screen shows the terms and I agree', async () => {
    const view = await mountForm(
      <CheckInScreen today={today({ consent: { ...today().consent, accepted: false } })} />,
    );
    expect(view.container.textContent).toContain('Check-in terms');
    expect(view.container.textContent).toContain('Check-in terms, shown as plain text.');
    expect(button(view.container, 'I agree')).not.toBeNull();
    expect(button(view.container, 'Check in')).toBeNull();

    await activate(button(view.container, 'I agree'));
    expect(actions.acceptConsentAction).toHaveBeenCalledWith(1, hash);
    expect(router.refresh).toHaveBeenCalledOnce();
    await view.unmount();
  });

  it('G2 the check-in button waits for a photo and the location', async () => {
    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: (_ok: unknown, fail: (err: { code: number }) => void) =>
          fail({ code: 1 }),
      },
    });
    const required = await mountForm(
      <CheckInScreen
        today={today({
          collectsPhoto: true,
          collectsLocation: true,
          policy: { photoRequired: true, locationRequired: true },
        })}
      />,
    );
    const submit = button(required.container, 'Check in');
    expect(submit?.getAttribute('aria-disabled')).toBe('true');
    expect(submit?.getAttribute('aria-describedby')).not.toBeNull();
    expect(required.container.textContent).toContain('Take a photo first');
    expect(required.container.textContent).toContain(LOCATION_REQUIRED);
    await required.unmount();

    const optional = await mountForm(
      <CheckInScreen
        today={today({
          collectsPhoto: false,
          collectsLocation: true,
          policy: { photoRequired: false, locationRequired: false },
        })}
      />,
    );
    expect(optional.container.textContent).toContain('Location denied');
    await optional.unmount();
  });

  it('G3 nothing collected: no camera, the notes say so', async () => {
    const view = await mountForm(<CheckInScreen today={today()} />);
    expect(view.container.textContent).not.toContain('Take photo');
    expect(view.container.textContent).toContain('Photo is not collected.');
    expect(view.container.textContent).toContain('Location is not collected.');
    expect(button(view.container, 'Check in')?.disabled).toBe(false);
    await view.unmount();
  });

  it('G4 a failed network says Not recorded and keeps the attempt key', async () => {
    actions.checkInAction
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce({ status: 'ok', checkin });
    const view = await mountForm(<CheckInScreen today={today()} />);

    await activate(button(view.container, 'Check in'));
    expect(view.container.textContent).toContain(
      'Not recorded. Try again, or request a correction.',
    );
    const firstKey = actions.checkInAction.mock.calls[0]?.[1];

    await activate(button(view.container, 'Check in'));
    expect(actions.checkInAction).toHaveBeenCalledTimes(2);
    expect(actions.checkInAction.mock.calls[1]?.[1]).toBe(firstKey);
    expect(view.container.textContent).toContain('Checked in at 09:00.');
    await view.unmount();
  });
});
