// RenderGate: at most `limit` calls run at once and the rest wait in arrival order. Real: the gate. Each call awaits
// a promise the test resolves by hand, so the test decides when a slot frees.
import { describe, expect, it } from 'vitest';

import { RenderGate } from './render-gate';

/** A call the test finishes by hand; `started` turns true when the gate lets it run. */
function manualCall(gate: RenderGate, value: string, peak: { max: number }) {
  let resolve!: (v: string) => void;
  let reject!: (e: unknown) => void;
  const call = {
    started: false,
    resolve: (v: string = value) => resolve(v),
    reject: (e: unknown) => reject(e),
    result: undefined as unknown as Promise<string>,
  };
  // The gate may call fn at once, so `call` must exist before run is called.
  call.result = gate.run(
    () =>
      new Promise<string>((res, rej) => {
        call.started = true;
        peak.max = Math.max(peak.max, gate.inFlight());
        resolve = res;
        reject = rej;
      }),
  );
  return call;
}

/** Lets pending promise callbacks run. */
const settle = () => new Promise<void>((r) => setImmediate(r));

describe('RenderGate', () => {
  it('runs at most one call at a time with limit 1', async () => {
    const gate = new RenderGate(1);
    const peak = { max: 0 };
    const calls = ['a', 'b', 'c'].map((v) => manualCall(gate, v, peak));
    const order: string[] = [];
    for (const c of calls) void c.result.then((v) => order.push(v));
    await settle();
    expect(calls.map((c) => c.started)).toEqual([true, false, false]);
    for (const c of calls) {
      c.resolve();
      await settle();
    }
    expect(await Promise.all(calls.map((c) => c.result))).toEqual(['a', 'b', 'c']);
    expect(order).toEqual(['a', 'b', 'c']);
    expect(peak.max).toBe(1);
    expect(gate.inFlight()).toBe(0);
  });

  it('runs two at once with limit 2', async () => {
    const gate = new RenderGate(2);
    const peak = { max: 0 };
    const calls = ['a', 'b', 'c'].map((v) => manualCall(gate, v, peak));
    await settle();
    expect(calls.map((c) => c.started)).toEqual([true, true, false]);
    expect(gate.inFlight()).toBe(2);
    calls[0]!.resolve();
    await settle();
    expect(calls[2]!.started).toBe(true);
    calls[1]!.resolve();
    calls[2]!.resolve();
    expect(await Promise.all(calls.map((c) => c.result))).toEqual(['a', 'b', 'c']);
    expect(peak.max).toBe(2);
    expect(gate.inFlight()).toBe(0);
  });

  it('a call that throws frees its slot', async () => {
    const gate = new RenderGate(1);
    const peak = { max: 0 };
    const first = manualCall(gate, 'a', peak);
    const second = manualCall(gate, 'b', peak);
    await settle();
    expect(second.started).toBe(false);
    const boom = new Error('chromium crashed');
    first.reject(boom);
    await expect(first.result).rejects.toBe(boom);
    await settle();
    expect(second.started).toBe(true);
    second.resolve();
    await expect(second.result).resolves.toBe('b');
    expect(gate.inFlight()).toBe(0);
  });

  it('refuses a limit outside 1 to 4', () => {
    for (const limit of [0, 5, 1.5]) {
      expect(() => new RenderGate(limit)).toThrow(
        new RangeError('render concurrency must be an integer from 1 to 4'),
      );
      expect(() => new RenderGate(limit)).toThrow(RangeError);
    }
  });
});
