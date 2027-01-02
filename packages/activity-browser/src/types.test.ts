import { describe, expect, it, vi } from 'vitest';

import { claimTabId, holdsTabId, releaseTabId } from './types.js';

describe('tab claim lock lifetime', () => {
  it('keeps the Web Lock held until page unload/release, never releasing early', async () => {
    let returnedHold: Promise<void> | null = null;
    let lockReleased = false;
    const request = vi.fn(
      (_name: string, _options: LockOptions, callback: (lock: Lock | null) => unknown) => {
        const lock = {} as Lock;
        const hold = Promise.resolve(callback(lock)) as Promise<void>;
        returnedHold = hold;
        hold.then(() => {
          lockReleased = true;
        });
        return hold;
      },
    );
    const storage = new Map<string, string>();
    vi.stubGlobal('navigator', { locks: { request } });
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
      },
      addEventListener: vi.fn(),
    });
    try {
      const first = await claimTabId('test_diag_tab');
      const second = await claimTabId('test_diag_tab');
      expect(second).toBe(first);
      expect(request).toHaveBeenCalledTimes(1);
      expect(holdsTabId('test_diag_tab')).toBe(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(lockReleased).toBe(false);
      expect(returnedHold).not.toBeNull();
      releaseTabId('test_diag_tab');
      await Promise.resolve();
      await Promise.resolve();
      expect(lockReleased).toBe(true);
      expect(holdsTabId('test_diag_tab')).toBe(false);
    } finally {
      releaseTabId('test_diag_tab');
      vi.unstubAllGlobals();
    }
  });

  it('falls back to an ephemeral UUID when storage/locks are unavailable', async () => {
    vi.stubGlobal('window', undefined);
    try {
      const id = await claimTabId('test_diag_tab_fallback');
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
