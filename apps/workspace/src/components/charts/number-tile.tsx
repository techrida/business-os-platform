import type { JSX } from 'react';

import type { Currency } from '@bos/contracts';

export function NumberTile(_props: {
  label: string;
  values: readonly { currency: Currency | null; value: string }[];
  href?: string;
}): JSX.Element {
  throw new Error('not implemented');
}
