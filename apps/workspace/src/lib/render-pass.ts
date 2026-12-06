import 'server-only';

import { cache } from 'react';

const renderScope = cache((): object => ({}));

/**
 * True only inside a server render pass, where React `cache` remembers answers. Inside a render pass both calls of
 * `renderScope` give the same object; outside one (a Server Action, a Route Handler, a unit test) `cache` calls
 * straight through, so each call makes a new object (`session.cache.test.ts:12-13`).
 */
export function inRenderPass(): boolean {
  return renderScope() === renderScope();
}
