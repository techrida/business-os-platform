// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';
import { SessionUnavailableError } from '@/lib/session-unavailable';

import RootError from './error';

describe('root error reporting', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'sendBeacon');
  });

  it('shows a reference and reports it with the digest and the path, never the message', async () => {
    const beacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    Object.defineProperty(navigator, 'sendBeacon', {
      value: beacon,
      configurable: true,
    });
    window.history.replaceState(null, '', '/invoices/42?page=2');

    const { container, unmount } = await mountForm(
      <RootError
        error={Object.assign(new Error('private detail'), { digest: '987654' })}
        retry={vi.fn()}
      />,
    );
    try {
      expect(beacon).toHaveBeenCalledTimes(1);
      const call = beacon.mock.calls[0];
      if (call === undefined) throw new Error('expected one sendBeacon call');
      const [endpoint, body] = call;
      expect(endpoint).toBe('/telemetry/errors');
      expect(body).toBeInstanceOf(Blob);
      const report = JSON.parse(await (body as Blob).text()) as {
        correlationId: string;
        digest: string | null;
        route: string;
      };
      const { correlationId, ...sent } = report;
      expect(sent).toEqual({ digest: '987654', route: '/invoices/42' });
      expect(correlationId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      expect(container.textContent).toContain(`Reference: ${correlationId}`);
      expect(container.textContent).not.toContain('private detail');
    } finally {
      await unmount();
    }
  });

  it('a session store outage sends nothing and shows no reference', async () => {
    const beacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    Object.defineProperty(navigator, 'sendBeacon', {
      value: beacon,
      configurable: true,
    });

    const { container, unmount } = await mountForm(
      <RootError error={{ digest: new SessionUnavailableError().digest }} retry={vi.fn()} />,
    );
    try {
      expect(beacon).not.toHaveBeenCalled();
      expect(container.textContent).toContain('Session check temporarily unavailable');
      expect(container.textContent).not.toContain('Reference:');
    } finally {
      await unmount();
    }
  });
});
