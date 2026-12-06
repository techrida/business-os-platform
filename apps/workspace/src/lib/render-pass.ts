import 'server-only';

/** True only inside a server render pass, where React `cache` remembers answers. */
export function inRenderPass(): boolean {
  throw new Error('not implemented');
}
