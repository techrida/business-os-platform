// @vitest-environment jsdom
import { ErrorBodySchema, SalesOrderDetailSchema, type SalesOrderDetail } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { releaseBlockedText, releasedText } from './release-delivery-text';

// The real release action runs behind the dialog: only the API, the session and Next are faked.
vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  apiFetch: vi.fn(),
  revalidatePath: vi.fn(),
  refresh: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/lib/bff', () => ({ requireStaffSession: mocks.requireStaffSession }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: mocks.apiFetch,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: mocks.refresh }),
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const { ReleaseDelivery } = await import('./release-delivery');

const KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORDER = '44444444-4444-4444-8444-444444444444';

type Can = NonNullable<SalesOrderDetail['can']>;
/** A `can` block as the API sends it, through the contract the page parses it with. */
const canOf = (over: Partial<Can>): Can =>
  SalesOrderDetailSchema.shape.can.unwrap().parse({
    markBillable: false,
    draftInvoice: false,
    releaseDelivery: false,
    releaseDeliveryBlockedBy: null,
    releaseDeliveryAllowedRoles: [],
    ...over,
  });

/**
 * An error body exactly as the API's error filter emits it. A `reason` survives only when it is one of the
 * contract's ERROR_REASONS (the delivery-hold 403s and the small-team 400 are); `allowedRoles` never does.
 */
const refusal = (status: number, code: string, message: string, reason?: string) => () =>
  Promise.resolve(
    new Response(
      JSON.stringify(
        ErrorBodySchema.parse({
          error: {
            code,
            message,
            correlationId: 'corr-1',
            ...(reason === undefined ? {} : { reason }),
          },
        }),
      ),
      { status },
    ),
  );

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({ accessToken: 't', roles: ['finance'] });
  mocks.apiFetch.mockResolvedValue(new Response('{}', { status: 201 }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(() => Promise.resolve());
};
const buttonNamed = (label: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent === label) ?? null;
const dialog = () => document.querySelector('[role="dialog"]');

async function typeReason(value: string) {
  const area = dialog()!.querySelector('textarea')!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
  await act(() => Promise.resolve(area.dispatchEvent(new Event('input', { bubbles: true }))));
}
async function send() {
  const form = dialog()!.querySelector('form') as HTMLFormElement;
  await act(() => Promise.resolve(form.requestSubmit()));
  await settle();
}
const mountAllowed = async (roles: Can['releaseDeliveryAllowedRoles'] = ['finance', 'founder']) => {
  const mounted = await mountForm(
    <ReleaseDelivery
      salesOrderId={ORDER}
      can={canOf({ releaseDelivery: true, releaseDeliveryAllowedRoles: roles })}
      idempotencyKey={KEY}
      reloadHref={`/sales-orders/${ORDER}`}
    />,
  );
  await click(buttonNamed('Release delivery', mounted.container));
  return mounted;
};
const sentKeys = () =>
  mocks.apiFetch.mock.calls.map(
    (c) =>
      ((c as [unknown, string, RequestInit])[2].headers as Record<string, string>)[
        'idempotency-key'
      ],
  );

describe('the Release delivery button when the caller may not release', () => {
  it.each([
    [
      'requester',
      ['finance', 'founder'],
      'You created this order, so someone else must release it.',
    ],
    [
      'amount',
      ['management', 'founder'],
      "At this order's amount, only Management or the Founder can release it.",
    ],
  ] as const)('is off with a plain reason when blocked by %s', async (blockedBy, roles, words) => {
    const mounted = await mountForm(
      <ReleaseDelivery
        salesOrderId={ORDER}
        can={canOf({
          releaseDeliveryBlockedBy: blockedBy,
          releaseDeliveryAllowedRoles: [...roles],
        })}
        idempotencyKey={KEY}
        reloadHref="/sales-orders/x"
      />,
    );
    const button = buttonNamed('Release delivery', mounted.container);
    expect(button?.disabled).toBe(true);
    expect(mounted.container.textContent).toContain(words);
    await click(button);
    expect(dialog()).toBeNull();
    expect(mounted.container.innerHTML).not.toContain(ORDER);
    await mounted.unmount();
  });
});

describe('the Release delivery button for a role without the permission', () => {
  it('is not there at all, disabled or not', async () => {
    const mounted = await mountForm(
      <ReleaseDelivery
        salesOrderId={ORDER}
        can={canOf({ releaseDeliveryBlockedBy: 'permission', releaseDeliveryAllowedRoles: [] })}
        idempotencyKey={KEY}
        reloadHref="/sales-orders/x"
      />,
    );
    expect(mounted.container.innerHTML).toBe('');
    await mounted.unmount();
  });
});

describe('releaseBlockedText', () => {
  it('words only the blockers that leave the button on the page', () => {
    expect(releaseBlockedText('requester', ['finance'])).toBe(
      'You created this order, so someone else must release it.',
    );
    expect(releaseBlockedText('amount', [])).toBe(
      'Your role cannot release an order of this amount.',
    );
    // A caller without the permission, or with no blocker named, sees no button, so there is nothing to explain.
    // @ts-expect-error 'permission' hides the button
    releaseBlockedText('permission', undefined);
    // @ts-expect-error no blocker hides the button
    releaseBlockedText(null, undefined);
  });
});

describe('releasing a delivery', () => {
  it('says who can release at this amount, sends the trimmed reason once with the page key, and refreshes', async () => {
    const mounted = await mountAllowed();
    expect(dialog()?.textContent).toContain(
      "At this order's amount, Finance or the Founder can release its delivery.",
    );
    expect(dialog()?.textContent).toContain('The person who created the order cannot release it.');
    await typeReason('  Customer collects on site today  ');
    await send();

    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    const [, path, init] = mocks.apiFetch.mock.calls[0] as [unknown, string, RequestInit];
    expect(path).toBe(`/v1/sales-orders/${ORDER}/delivery-release`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ reason: 'Customer collects on site today' });
    expect(sentKeys()).toEqual([KEY]);
    expect(mocks.success).toHaveBeenCalledWith('Delivery released');
    expect(mocks.refresh).toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/sales-orders/${ORDER}`);
    await mounted.unmount();
  });

  it('uses the general rule when the API names no roles', async () => {
    const mounted = await mountAllowed([]);
    expect(dialog()?.textContent).toContain(
      'Finance can release orders up to the amount set in Sales settings; above it, Management. The Founder can release any order.',
    );
    await mounted.unmount();
  });

  it('asks for a reason before calling the API', async () => {
    const mounted = await mountAllowed();
    await typeReason('   ');
    await send();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain('Say why the delivery is released now.');
    await mounted.unmount();
  });

  it('says the creator cannot release on requester_cannot_release, with a reload link, and sends a new key on the next try', async () => {
    mocks.apiFetch.mockImplementation(
      refusal(
        403,
        'forbidden',
        'The person who created this order cannot release its delivery',
        'requester_cannot_release',
      ),
    );
    const mounted = await mountAllowed();
    await typeReason('Customer collects on site today');
    await send();
    const alert = dialog()?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(
      'You created this order, so someone else must release it. Reload this page to see who can.',
    );
    expect(alert?.querySelector('a')?.getAttribute('href')).toBe(`/sales-orders/${ORDER}`);
    expect(mocks.success).not.toHaveBeenCalled();

    await send();
    const [first, second] = sentKeys();
    expect(first).toBe(KEY);
    expect(second).not.toBe(KEY);
    await mounted.unmount();
  });

  it.each([
    [
      'role_cannot_release_amount',
      'Only Management or Founder may release the delivery of an order of this amount',
      'Your role cannot release an order of this amount. The amount set in Sales settings may have changed; reload this page to see who can.',
    ],
    [
      'no_permission',
      'Forbidden',
      'Only Finance, Management or the Founder can release a delivery. Ask an administrator if you need to.',
    ],
    [
      'out_of_scope',
      'Forbidden',
      'Your release access does not reach this order, so someone else must release its delivery.',
    ],
  ] as const)('words a 403 with reason %s, with a reload link', async (reason, message, words) => {
    mocks.apiFetch.mockImplementation(refusal(403, 'forbidden', message, reason));
    const mounted = await mountAllowed();
    await typeReason('Customer collects on site today');
    await send();
    const alert = dialog()?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(words);
    expect(alert?.querySelector('a')?.getAttribute('href')).toBe(`/sales-orders/${ORDER}`);
    expect(mocks.success).not.toHaveBeenCalled();
    await mounted.unmount();
  });

  const GENERIC =
    'You cannot release this delivery: you created this order, or your role cannot release an order of this amount.';

  it('falls back to the general refusal for a 403 with no reason', async () => {
    mocks.apiFetch.mockImplementation(refusal(403, 'forbidden', 'Forbidden'));
    const mounted = await mountAllowed();
    await typeReason('Customer collects on site today');
    await send();
    const alert = dialog()?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(GENERIC);
    expect(alert?.querySelector('a')?.getAttribute('href')).toBe(`/sales-orders/${ORDER}`);
    await mounted.unmount();
  });

  it('falls back to the general refusal for a 403 with a reason this workspace does not know', async () => {
    // Raw JSON: a newer API's reason is outside the contract's enum, so the body is built by hand.
    mocks.apiFetch.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: {
              code: 'forbidden',
              message: 'Forbidden',
              correlationId: 'corr-1',
              reason: 'some_future_reason',
            },
          }),
          { status: 403 },
        ),
      ),
    );
    const mounted = await mountAllowed();
    await typeReason('Customer collects on site today');
    await send();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(GENERIC);
    await mounted.unmount();
  });

  it('says the delivery was already released on delivery_already_released, and that the order is not open on sales_order_not_open', async () => {
    mocks.apiFetch.mockImplementation(
      refusal(409, 'delivery_already_released', 'This delivery was already released'),
    );
    const mounted = await mountAllowed();
    await typeReason('Customer collects on site today');
    await send();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
      'This delivery was already released. Reload this page to see who released it.',
    );

    mocks.apiFetch.mockImplementation(
      refusal(409, 'sales_order_not_open', 'A cancelled sales order has no delivery to release'),
    );
    await send();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
      'This order is no longer confirmed, so its delivery cannot be released.',
    );

    // Any other conflict is not taken for an already released delivery.
    mocks.apiFetch.mockImplementation(refusal(409, 'conflict', 'Conflict'));
    await send();
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).not.toContain(
      'already released',
    );
    await mounted.unmount();
  });
});

describe('releasing an order only its creator, the Founder, can release (small-team rule)', () => {
  const HINT = 'You are the only person who can release this; a reason is required.';
  const mountSole = async (sole: boolean | undefined) => {
    const mounted = await mountForm(
      <ReleaseDelivery
        salesOrderId={ORDER}
        can={canOf({
          releaseDelivery: true,
          releaseDeliveryAllowedRoles: ['founder'],
          ...(sole === undefined ? {} : { releaseSoleEligible: sole }),
        })}
        idempotencyKey={KEY}
        reloadHref={`/sales-orders/${ORDER}`}
      />,
    );
    await click(buttonNamed('Release delivery', mounted.container));
    return mounted;
  };

  it('shows the hint beside the reason only when the API says the caller is the only one who can release', async () => {
    const sole = await mountSole(true);
    const area = dialog()!.querySelector('textarea')!;
    const described = (area.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(described).toContain(HINT);
    // The creator may release here, so the dialog does not tell them the creator cannot.
    expect(dialog()?.textContent).not.toContain(
      'The person who created the order cannot release it.',
    );
    await sole.unmount();

    for (const flag of [false, undefined]) {
      const mounted = await mountSole(flag);
      expect(dialog()?.textContent).not.toContain(HINT);
      expect(dialog()?.textContent).toContain('Why the delivery should go ahead now.');
      expect(dialog()?.textContent).toContain(
        'The person who created the order cannot release it.',
      );
      await mounted.unmount();
    }
  });

  it('still needs a reason: a blank one never reaches the API, a real one is sent once', async () => {
    const mounted = await mountSole(true);
    const area = dialog()!.querySelector('textarea')!;
    expect(area.required).toBe(true);
    expect(area.maxLength).toBe(1000);
    await typeReason('   ');
    await send();
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain('Say why the delivery is released now.');

    await typeReason('  Only founder on the team; customer collects today  ');
    await send();
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    const [, , init] = mocks.apiFetch.mock.calls[0] as [unknown, string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      reason: 'Only founder on the team; customer collects today',
    });
    expect(mocks.success).toHaveBeenCalledWith('Delivery released');
    await mounted.unmount();
  });

  it('puts a sole_eligible_reason_required refusal on the reason field', async () => {
    mocks.apiFetch.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify(
            ErrorBodySchema.parse({
              error: {
                code: 'bad_request',
                message: 'A reason is required',
                correlationId: 'corr-1',
                reason: 'sole_eligible_reason_required',
              },
            }),
          ),
          { status: 400 },
        ),
      ),
    );
    const mounted = await mountSole(true);
    await typeReason('Customer collects on site today');
    await send();
    const area = dialog()!.querySelector('textarea')!;
    const described = (area.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(described).toContain(
      'You are the only person who can release this delivery, so say why it is released now.',
    );
    expect(mocks.success).not.toHaveBeenCalled();
    await mounted.unmount();
  });
});

describe('refusals that are not about the release rule', () => {
  it('uses the kernel words for a 403 with a contract reason the release does not map and for another 409 code', async () => {
    // Not a release-rule reason, so the kernel words it.
    mocks.apiFetch.mockImplementation(refusal(403, 'forbidden', 'Forbidden', 'mfa_required'));
    const mounted = await mountAllowed();
    await typeReason('Customer collects on site today');
    await send();
    const first = dialog()?.querySelector('[role="alert"]')?.textContent ?? '';
    expect(first).toContain('This action needs a second sign-in step (MFA).');
    expect(first).not.toContain('you created this order');

    mocks.apiFetch.mockImplementation(refusal(409, 'stale_access', 'Your access changed'));
    await send();
    const second = dialog()?.querySelector('[role="alert"]')?.textContent ?? '';
    expect(second).not.toBe('');
    expect(second).not.toContain('already released');
    await mounted.unmount();
  });
});

describe('releasedText', () => {
  it('names who released it, when and why, or says the advance was paid', () => {
    expect(
      releasedText({
        kind: 'override',
        releasedAt: '2026-11-20T06:15:00.000Z',
        releasedByName: 'Sita Sharma',
        reason: 'Customer collects on site today',
      }),
    ).toMatch(/^Released by Sita Sharma on .*2026.*: Customer collects on site today$/);
    expect(
      releasedText({ kind: 'advance_paid', releasedAt: null, releasedByName: null, reason: null }),
    ).toBe('Released: advance paid');
    expect(
      releasedText({ kind: 'no_advance', releasedAt: null, releasedByName: null, reason: null }),
    ).toBe('Released: no advance on this order');
    expect(
      releasedText({
        kind: 'override',
        releasedAt: '2026-11-20T06:15:00.000Z',
        releasedByName: null,
        reason: 'Board approved',
      }),
    ).toMatch(/^Released on .*: Board approved$/);
    expect(releasedText(null)).toBeNull();
    expect(releasedText(undefined)).toBeNull();
  });

  it('names a credit-terms release', () => {
    expect(
      releasedText({ kind: 'credit_terms', releasedAt: null, releasedByName: null, reason: null }),
    ).toBe('Released: customer credit terms');
  });
});
