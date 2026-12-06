'use client';

import type { CatalogCategoryView } from '@bos/contracts';

export function CategoryDialog(_props: {
  mode: 'create' | 'edit';
  categories: readonly CatalogCategoryView[];
}): never {
  throw new Error('not implemented');
}
