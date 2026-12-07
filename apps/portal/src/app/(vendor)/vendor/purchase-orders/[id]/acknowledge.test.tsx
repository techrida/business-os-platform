import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { samplePo } from '@/components/vendor/vendor-fixtures';
import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

import { IDEM, PO, Redirect, stubPortalEnv, vendorSession } from '../../_upload/test-kit';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));

const { AcknowledgementSection } = await import('./acknowledgement-section');
const { acknowledgePurchaseOrderAction } = await import('./actions');
const { ackRefusal } = await import('./ack-refusal');

const fetchMock = vi.fn<typeof fetch>();
const display = {
  numberSystems: { NPR: 'international', INR: 'south_asian', USD: 'international' },
  dateFormat: 'dd/MM/yyyy',
} as const;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const button = (html: string, label: string) =>
  new RegExp(`<button[^>]*>\\s*${escape(label)}\\s*</button>`).test(html);

function section(over: Parameters<typeof samplePo>[0] = {}) {
  return renderToStaticMarkup(
    <AcknowledgementSection
      view={samplePo({ status: 'issued', ...over })}
      capability="full"
      display={display}
      idempotencyKey={IDEM}
    />,
  );
}

beforeEach(() => {
  stubPortalEnv();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  getSession.mockReset();
  getSession.mockResolvedValue(vendorSession());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('the vendor answer section', () => {
  it('awaiting shows the two buttons for a full vendor', () => {
    const html = section({
      acknowledgement: { versionNo: 1, state: 'awaiting', promisedOn: null, acknowledgedAt: null },
    });
    expect(text(html)).toContain('Awaiting your answer');
    expect(button(html, 'Acknowledge')).toBe(true);
    expect(button(html, 'Cannot fulfil')).toBe(true);
  });

  it('a later version asks again', () => {
    const html = section({
      acknowledgement: { versionNo: 3, state: 'awaiting', promisedOn: null, acknowledgedAt: null },
    });
    expect(text(html)).toContain('This order changed. Please answer again.');
  });

  it('acknowledged shows the date and no buttons', () => {
    const html = section({
      acknowledgement: {
        versionNo: 2,
        state: 'acknowledged',
        promisedOn: '2026-12-20',
        acknowledgedAt: '2026-12-01T06:00:00.000Z',
      },
    });
    expect(text(html)).toContain('You acknowledged version 2 on');
    expect(button(html, 'Acknowledge')).toBe(false);
  });
});

describe('acknowledgePurchaseOrderAction', () => {
  it('cannot fulfil needs a note', async () => {
    const form = new FormData();
    form.set('idempotencyKey', IDEM);
    form.set('purchaseOrderId', PO);
    form.set('versionNo', '2');
    form.set('decision', 'cannot_fulfil');
    form.set('note', '   ');
    const state = await acknowledgePurchaseOrderAction({ key: IDEM }, form);
    expect(state.fieldErrors?.note).toBe('Say why you cannot fulfil this order.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('ackRefusal', () => {
  const refusal = (code: string, message: string) =>
    new ApiError(409, message, { error: { code, message } });

  it('a stale version and an already answered version get their own words', () => {
    expect(ackRefusal(refusal('version_superseded', 'A newer version exists.'), IDEM)?.error).toBe(
      'This order changed. Please answer again.',
    );
    expect(ackRefusal(refusal('version_superseded', 'A newer version exists.'), IDEM)?.reload).toBe(
      true,
    );
    expect(
      ackRefusal(
        refusal('conflict', 'This purchase order version has already been answered.'),
        IDEM,
      )?.error,
    ).toMatch(/^This order version was already answered/);
    expect(
      ackRefusal(
        refusal('conflict', 'The first request with this Idempotency-Key did not finish'),
        IDEM,
      ),
    ).toBeUndefined();
  });
});
