import type { MergeValues, TemplateSnapshot } from '@bos/contracts';

import type { RenderContext } from './layouts/shared';

export interface RenderedBlock {
  key: string;
  title: string;
  /** The full `<section class="block">`. */
  html: string;
}

export function renderTemplateBlocks(snapshot: TemplateSnapshot, values: MergeValues): RenderedBlock[] {
  void snapshot;
  void values;
  throw new Error('not implemented');
}

export function quotationMergeValues(ctx: RenderContext): MergeValues {
  void ctx;
  throw new Error('not implemented');
}
