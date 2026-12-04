import { describe, expect, it, vi } from 'vitest';

import { compareValkeyInstance, watchValkeyInstance } from './valkey-instance';

const apiReady = (instance: string | undefined, status = 200) =>
  Promise.resolve(
    new Response(
      JSON.stringify(
        status === 200
          ? { status: 'ok', info: { valkey: { status: 'up', ...(instance ? { instance } : {}) } } }
          : {
              status: 'error',
              error: { db: { status: 'down' } },
              info: { valkey: { status: 'up', instance } },
            },
      ),
      { status },
    ),
  );

describe('compareValkeyInstance (PROD-U40 F7)', () => {
  it('is the same when the API reports the value this app reads from its own Valkey', async () => {
    expect(
      await compareValkeyInstance({
        readOwn: () => Promise.resolve('v1'),
        fetchApi: () => apiReady('v1'),
      }),
    ).toBe('same');
  });

  it('is different when the values differ, or this Valkey has none while the API has one', async () => {
    expect(
      await compareValkeyInstance({
        readOwn: () => Promise.resolve('v2'),
        fetchApi: () => apiReady('v1'),
      }),
    ).toBe('different');
    expect(
      await compareValkeyInstance({
        readOwn: () => Promise.resolve(null),
        fetchApi: () => apiReady('v1'),
      }),
    ).toBe('different');
  });

  it('is the same on a first boot: the API creates the value while answering, and this app reads after it', async () => {
    // One shared Valkey that holds no value yet; readiness creates it on the way (SET NX).
    const shared = new Map<string, string>();
    const fetchApi = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (!shared.has('instance')) shared.set('instance', 'v1');
      return apiReady(shared.get('instance'));
    };
    expect(
      await compareValkeyInstance({
        readOwn: () => Promise.resolve(shared.get('instance') ?? null),
        fetchApi,
      }),
    ).toBe('same');
  });

  it('reads the value also from a 503 readiness answer (another dependency down)', async () => {
    expect(
      await compareValkeyInstance({
        readOwn: () => Promise.resolve('v1'),
        fetchApi: () => apiReady('v1', 503),
      }),
    ).toBe('same');
  });

  it('is unknown, never different, when either side cannot be read', async () => {
    const own = () => Promise.resolve('v1');
    expect(
      await compareValkeyInstance({
        readOwn: own,
        fetchApi: () => Promise.reject(new Error('down')),
      }),
    ).toBe('unknown');
    expect(await compareValkeyInstance({ readOwn: own, fetchApi: () => apiReady(undefined) })).toBe(
      'unknown',
    );
    expect(
      await compareValkeyInstance({
        readOwn: own,
        fetchApi: () => Promise.resolve(new Response('<html>', { status: 502 })),
      }),
    ).toBe('unknown');
    expect(
      await compareValkeyInstance({
        readOwn: () => Promise.reject(new Error('valkey down')),
        fetchApi: () => apiReady('v1'),
      }),
    ).toBe('unknown');
  });
});

describe('watchValkeyInstance', () => {
  const deps = (results: Array<'same' | 'different' | 'unknown'>, production: boolean) => {
    const compare = vi.fn(() => Promise.resolve(results.shift() ?? 'unknown'));
    return {
      compare,
      production,
      exit: vi.fn(),
      log: vi.fn(),
      sleep: vi.fn((_ms: number) => Promise.resolve()),
    };
  };

  it('stops a production server on a definite mismatch, logging it', async () => {
    const d = deps(['unknown', 'different', 'different'], true);
    await watchValkeyInstance(d);
    expect(d.compare).toHaveBeenCalledTimes(3);
    expect(d.log).toHaveBeenCalledWith(
      'error',
      expect.stringContaining('valkey.instance_mismatch'),
    );
    expect(d.exit).toHaveBeenCalledWith(1);
  });

  it('only warns outside production', async () => {
    const d = deps(['different', 'different'], false);
    await watchValkeyInstance(d);
    expect(d.log).toHaveBeenCalledWith('warn', expect.stringContaining('valkey.instance_mismatch'));
    expect(d.exit).not.toHaveBeenCalled();
  });

  it('compares again before stopping the server, and keeps it when the second answer agrees', async () => {
    const d = deps(['different', 'same'], true);
    await watchValkeyInstance(d);
    expect(d.compare).toHaveBeenCalledTimes(2);
    expect(d.exit).not.toHaveBeenCalled();
    expect(d.log).not.toHaveBeenCalledWith(
      'error',
      expect.stringContaining('valkey.instance_mismatch'),
    );
  });

  it('stops checking once both sides agree, and never stops the server while it cannot tell', async () => {
    const same = deps(['unknown', 'same'], true);
    await watchValkeyInstance(same);
    expect(same.compare).toHaveBeenCalledTimes(2);
    expect(same.exit).not.toHaveBeenCalled();

    const late = deps([...Array<'unknown'>(30).fill('unknown'), 'same'], true);
    await watchValkeyInstance(late);
    expect(late.compare).toHaveBeenCalledTimes(31);
    expect(late.exit).not.toHaveBeenCalled();
  });

  it('keeps comparing with a capped backoff while it cannot tell, and warns once', async () => {
    // Long past the old 40-attempt give-up, a mismatch still stops a production server.
    const d = deps([...Array<'unknown'>(60).fill('unknown'), 'different', 'different'], true);
    await watchValkeyInstance(d);
    expect(d.compare).toHaveBeenCalledTimes(62);
    expect(d.exit).toHaveBeenCalledWith(1);
    const waits = d.sleep.mock.calls.map(([ms]) => ms);
    expect(waits.slice(0, 6)).toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 300_000]);
    expect(Math.max(...waits)).toBe(300_000);
    const unchecked = d.log.mock.calls.filter(([, line]) =>
      String(line).includes('valkey.instance_unchecked'),
    );
    expect(unchecked).toEqual([['warn', expect.any(String)]]);
  });
});
