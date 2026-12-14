
'use client';

import type * as React from 'react';

export interface SignaturePadProps {
  /** A PNG of the drawing after each stroke; null after Clear. */
  onChange(png: Blob | null): void;
  disabled?: boolean;
}

export function SignaturePad(_props: SignaturePadProps): React.JSX.Element {
  throw new Error('not implemented');
}
