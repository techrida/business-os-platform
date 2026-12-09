import { describe, expect, it, vi } from 'vitest';

import { inRenderPass } from './render-pass';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

// Outside a server render React's `cache` calls straight through, so a stand-in memoises by
// argument the way `cache` does inside one render. `renderCache.clear()` starts a new render.
const renderCache = vi.hoisted(() => new Map<unknown, Map<unknown, unknown>>());
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  cache: <A, R>(fn: (arg: A) => R) => {
    const memo = new Map<unknown, unknown>();
    renderCache.set(fn, memo);
    return (arg: A): R => {
      if (!memo.has(arg)) memo.set(arg, fn(arg));
      return memo.get(arg) as R;
    };
  },
}));

describe('inRenderPass', () => {
  it('is true where cache remembers', () => {
    expect(inRenderPass()).toBe(true);
  });
});
