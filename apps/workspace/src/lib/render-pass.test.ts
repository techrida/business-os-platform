import { describe, expect, it, vi } from 'vitest';

import { inRenderPass } from './render-pass';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

describe('inRenderPass', () => {
  it('is false outside a render pass', () => {
    // Real React: outside a server render `cache` calls straight through and remembers nothing.
    expect(inRenderPass()).toBe(false);
  });
});
