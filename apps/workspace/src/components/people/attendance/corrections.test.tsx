// @vitest-environment jsdom
import type { AttendanceCorrectionDto, AttendancePeriodDto } from '@bos/contracts';
import Link from 'next/link';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { choose, click, fill, mountForm } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const correctionActions = vi.hoisted(() => ({
  saveCorrectionDraftAction: vi.fn(),
  submitCorrectionAction: vi.fn(),
  cancelCorrectionAction: vi.fn(),
}));
vi.mock('@/app/(app)/attendance/corrections/actions', () => correctionActions);
const periodActions = vi.hoisted(() => ({
  lockPeriodAction: vi.fn(),
  requestReopenAction: vi.fn(),
}));
vi.mock('@/app/(app)/attendance/periods/actions', () => periodActions);
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast }));

const { CorrectionList } = await import('./correction-list');
const { CorrectionForm } = await import('./correction-form');
const { PeriodList } = await import('./period-list');
const { ReopenDialog } = await import('./reopen-dialog');

const ID = '00000000-0000-4000-8000-0000000000c1';
const E1 = '00000000-0000-4000-8000-0000000000e1';
const U1 = '00000000-0000-4000-8000-0000000000a1';
const AT = '2026-11-02T04:00:00.000Z';

const correction = (over: Partial<AttendanceCorrectionDto> = {}): AttendanceCorrectionDto => ({
  id: ID,
  number: 'ATC-2083/84-00001',
  employeeId: E1,
  workDate: '2026-11-02',
  kind: 'missed_punch',
  requestedIn: '2026-11-02T03:30:00.000Z',
  requestedOut: null,
  reason: 'Forgot to punch in',
  status: 'manager_approved',
  approvalRequestId: null,
  lockedPeriod: false,
  appliedAt: null,
  filedBy: U1,
  submittedAt: null,
  decidedAt: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  employee: {
    id: E1,
    employeeNo: 'EMP-0001',
    displayName: 'Anita Break',
    userId: U1,
  },
  evidenceDocumentIds: [],
  ...over,
});

const period = (over: Partial<AttendancePeriodDto> = {}): AttendancePeriodDto => ({
  id: ID,
  periodStart: '2026-10-18',
  periodEnd: '2026-11-16',
  bsYear: 2083,
  bsMonth: 7,
  status: 'open',
  lockCount: 0,
  lockedBy: null,
  lockedAt: null,
  reopenRequestId: null,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  label: 'Kartik 2083',
  queuedDays: 0,
  registerStatus: null,
  lockedByName: null,
  ...over,
});

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
  vi.clearAllMocks();
  correctionActions.saveCorrectionDraftAction.mockResolvedValue({
    ok: true,
    correction: correction({ status: 'draft' }),
    message: 'Draft saved.',
  });
  correctionActions.submitCorrectionAction.mockResolvedValue({
    ok: true,
    correction: correction({ status: 'submitted' }),
    message: 'Correction sent.',
  });
  correctionActions.cancelCorrectionAction.mockResolvedValue({
    ok: true,
    correction: correction({ status: 'cancelled' }),
    message: 'Correction cancelled.',
  });
  periodActions.lockPeriodAction.mockResolvedValue({
    ok: true,
    period: period({ status: 'locked', lockCount: 1 }),
    message: 'Period locked.',
  });
  periodActions.requestReopenAction.mockResolvedValue({
    ok: true,
    period: period({ status: 'locked' }),
    message: 'Reopening asked. Finance and Management will decide.',
  });
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function typeSegment(segment: Element, text: string) {
  for (const data of text) {
    const event = new InputEvent('beforeinput', {
      data,
      inputType: 'insertText',
      bubbles: true,
      cancelable: true,
    });
    await act(() => Promise.resolve(segment.dispatchEvent(event)));
  }
}

async function fillDateTime(container: HTMLElement, labelText: string, day: string) {
  const label = [...container.querySelectorAll('label')].find((el) =>
    el.textContent?.trim().startsWith(labelText),
  );
  if (!label) throw new Error(`Missing field ${labelText}`);
  const field = label.closest('div')?.parentElement;
  if (!field) throw new Error(`Missing field wrapper ${labelText}`);
  const [year, month, date] = day.split('-');
  const segments = (type: string) => field.querySelector(`[data-type="${type}"]`);
  await typeSegment(segments('day')!, date!);
  await typeSegment(segments('month')!, month!);
  await typeSegment(segments('year')!, year!);
  await typeSegment(segments('hour')!, '09');
  await typeSegment(segments('minute')!, '15');
}

describe('attendance corrections components', () => {
  it('G1 the list shows kind, times and status words', async () => {
    const rows = [
      correction(),
      correction({
        id: '00000000-0000-4000-8000-0000000000c2',
        number: 'ATC-2083/84-00002',
        kind: 'wrong_time',
        requestedIn: '2026-11-03T03:30:00.000Z',
        requestedOut: '2026-11-03T11:30:00.000Z',
        status: 'approved',
      }),
    ];
    mounted = await mountForm(<CorrectionList corrections={rows} showEmployee />);
    const text = mounted.container.textContent ?? '';
    expect(text).toContain('Missed punch');
    expect(text).toContain('09:15');
    expect(text).toContain('Not given');
    expect(text).toContain('Waiting for HR');
    expect(text).toContain('Anita Break');
    await mounted.unmount();
    mounted = undefined;

    const empty = await mountForm(
      <CorrectionList
        corrections={[]}
        showEmployee={false}
        emptyAction={<Link href="/attendance/corrections/new">Request correction</Link>}
      />,
    );
    expect(empty.container.textContent).toContain('No corrections yet');
    expect(empty.container.querySelector('a')?.getAttribute('href')).toBe(
      '/attendance/corrections/new',
    );
    await empty.unmount();
  });

  it('G2 the form asks for both times on remote work and posts Kathmandu times', async () => {
    mounted = await mountForm(
      <CorrectionForm
        correction={null}
        employees={null}
        defaultEmployeeId={null}
        defaultDate="2026-11-02"
        today="2026-12-07"
        title="Request correction"
        backHref="/attendance/corrections"
      />,
    );
    const container = mounted.container;
    await choose(container, 'kind', 'Worked remotely');
    expect(container.textContent).toContain('Give the start and the end time.');
    expect(container.textContent).toContain('Kathmandu time.');
    await fillDateTime(container, 'Check-in time', '2026-11-02');
    await fillDateTime(container, 'Check-out time', '2026-11-02');
    await fill(container.querySelector('textarea[name="reason"]'), 'Forgot to punch in');
    const save = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Save draft',
    );
    await click(save ?? null);
    await act(() => Promise.resolve());
    expect(correctionActions.saveCorrectionDraftAction).toHaveBeenCalledTimes(1);
    const input = correctionActions.saveCorrectionDraftAction.mock.calls[0]?.[0] as {
      id: string | null;
      correction: { kind: string; requestedIn: string; requestedOut: string };
    };
    expect(input.id).toBeNull();
    expect(input.correction.kind).toBe('remote_work');
    expect(input.correction.requestedIn).toMatch(/\+05:45$/);
    expect(input.correction.requestedOut).toMatch(/\+05:45$/);
    expect(container.querySelectorAll('input[type="checkbox"], input[type="radio"]')).toHaveLength(
      0,
    );
  });

  it('G3 the period list offers Lock and Ask to reopen only when they apply', async () => {
    const periods = [
      period(),
      period({
        id: '00000000-0000-4000-8000-0000000000c2',
        label: 'Mangsir 2083',
        periodEnd: '2026-12-16',
      }),
      period({
        id: '00000000-0000-4000-8000-0000000000c3',
        label: 'Ashwin 2083',
        status: 'locked',
        lockedByName: 'Hari HR',
      }),
      period({
        id: '00000000-0000-4000-8000-0000000000c4',
        label: 'Bhadra 2083',
        status: 'locked',
        reopenRequestId: '00000000-0000-4000-8000-0000000000d4',
      }),
    ];
    mounted = await mountForm(
      <PeriodList
        periods={periods}
        today="2026-12-07"
        canLock
        reopenScopes={['period_and_register']}
      />,
    );
    const container = mounted.container;
    const text = container.textContent ?? '';
    expect(text).toContain('Period');
    expect(text).toContain('Status');
    expect(text).toContain('Locked by');
    expect(text).toContain('Locked on');
    expect(text).toContain('Reopening asked');
    const buttons = [...container.querySelectorAll('button')];
    const lock = buttons.filter((button) => button.textContent?.trim() === 'Lock');
    const reopen = buttons.filter((button) => button.textContent?.trim() === 'Ask to reopen');
    expect(lock).toHaveLength(1);
    expect(reopen).toHaveLength(1);
    const rows = [...container.querySelectorAll('tbody tr')];
    expect(rows[0]?.textContent).toContain('Lock');
    expect(rows[2]?.textContent).toContain('Ask to reopen');
    expect(rows[3]?.textContent).toContain('Reopening asked');
    await mounted.unmount();
    mounted = undefined;

    const noKeys = await mountForm(
      <PeriodList periods={periods} today="2026-12-07" canLock={false} reopenScopes={[]} />,
    );
    const none = [...noKeys.container.querySelectorAll('button')];
    expect(none).toHaveLength(0);
    await noKeys.unmount();
  });

  it('G4 the reopen dialog sends the chosen scope with one key', async () => {
    mounted = await mountForm(
      <ReopenDialog
        period={{ ...period({ status: 'locked', version: 2 }), id: ID }}
        scopes={['period_and_register', 'register_only']}
        onDone={vi.fn()}
      />,
    );
    await choose(document.body, 'scope', 'Register only');
    await fill(document.querySelector('textarea[name="reason"]'), 'Wrong import');
    const send = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Send',
    );
    await click(send ?? null);
    await click(send ?? null);
    await act(() => Promise.resolve());
    type ReopenInput = {
      id: string;
      expectedVersion: number;
      scope: string;
      reason: string;
      key: string;
    };
    const calls = periodActions.requestReopenAction.mock.calls as [ReopenInput][];
    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const [input] of calls) {
      expect(input).toMatchObject({
        id: ID,
        expectedVersion: 2,
        scope: 'register_only',
        reason: 'Wrong import',
      });
      expect(typeof input.key).toBe('string');
    }
    const keys = new Set(calls.map(([input]) => input.key));
    expect(keys.size).toBe(1);
  });
});
