// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { registerServiceWorker } from './pwa';

function stubServiceWorker(register: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'serviceWorker', {
    value: { register },
    configurable: true,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  Reflect.deleteProperty(navigator, 'webdriver');
});

describe('registerServiceWorker', () => {
  it('R1 registers /sw.js for the whole site in a compiled build', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const register = vi.fn().mockResolvedValue({});
    stubServiceWorker(register);
    registerServiceWorker();
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('R2 does nothing in development or under a test robot', () => {
    const register = vi.fn().mockResolvedValue({});
    stubServiceWorker(register);
    vi.stubEnv('NODE_ENV', 'development');
    registerServiceWorker();
    expect(register).not.toHaveBeenCalled();

    vi.stubEnv('NODE_ENV', 'production');
    Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true });
    registerServiceWorker();
    expect(register).not.toHaveBeenCalled();
  });

  it('R3 a refused registration is swallowed', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    stubServiceWorker(vi.fn().mockRejectedValue(new Error('SecurityError')));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      expect(() => registerServiceWorker()).not.toThrow();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
