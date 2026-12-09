// @vitest-environment jsdom
// The recurring billing card on a sales order (P7 C21).
import type { RecurrenceDto } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const { RecurrenceCard } = await import('./recurrence-card');

const ID = '11111111-1111-4111-8111-111111111111';
const KEYS = {
  renew: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  end: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
};

const recurrence = (over: Partial<RecurrenceDto> = {}): RecurrenceDto => ({
  id: '22222222-2222-4222-8222-222222222222',
  frequency: 'monthly',
  calendar: 'bs',
  billTiming: 'advance',
  periodAmount: '50000.00',
  termPeriods: 2,
  firstPeriodStart: '2025-07-17',
  renewalMode: 'notify',
  renewalNoticeDays: 30,
  status: 'active',
  endedAt: null,
  endReason: null,
  renewalDueOn: '2025-08-01',
  periods: [
    {
      scheduleLineId: '33333333-3333-4333-8333-333333333333',
      seq: 1,
      periodStart: '2025-07-17',
      periodEnd: '2025-08-16',
      plannedDate: '2025-07-17',
      amount: '56500.00',
      status: 'invoiced',
    },
    {
      scheduleLineId: '44444444-4444-4444-8444-444444444444',
      seq: 2,
      periodStart: '2025-08-17',
      periodEnd: '2025-09-16',
      plannedDate: '2025-08-17',
      amount: '56500.00',
      status: 'planned',
    },
  ],
  version: 1,
  ...over,
});

const render = (r: RecurrenceDto, canRenew: boolean, canEnd = canRenew) =>
  renderToStaticMarkup(
    <RecurrenceCard
      recurrence={r}
      salesOrderId={ID}
      currency="NPR"
      numberSystems={DEFAULT_NUMBER_SYSTEMS}
      canRenew={canRenew}
      canEnd={canEnd}
      idempotencyKeys={KEYS}
      reloadHref={`/sales-orders/${ID}`}
    />,
  );
const textOf = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('RecurrenceCard', () => {
  it('U2 lists each period with its BS billing day, amount and status', () => {
    const text = textOf(render(recurrence(), true));
    expect(text).toContain('Recurring billing');
    expect(text).toMatch(/Period\s+Bills on\s+Amount\s+Status/);
    expect(text).toContain('01 Shrawan 2082 BS');
    expect(text).toContain('56,500.00');
    expect(text).toContain('Invoiced');
    expect(text).toContain('Planned');
  });

  it('U3 offers Renew and End recurrence only to a caller who may change an active recurrence', () => {
    const allowed = textOf(render(recurrence(), true));
    expect(allowed).toContain('Renew');
    expect(allowed).toContain('End recurrence');
    expect(textOf(render(recurrence(), false))).not.toContain('End recurrence');
    const endOnly = textOf(render(recurrence({ renewalMode: 'none' }), false, true));
    expect(endOnly).not.toContain('Renew');
    expect(endOnly).toContain('End recurrence');
    const ended = textOf(render(recurrence({ status: 'ended', endReason: 'Customer left' }), true));
    expect(ended).not.toContain('End recurrence');
    expect(ended).toContain('Customer left');
  });
});
