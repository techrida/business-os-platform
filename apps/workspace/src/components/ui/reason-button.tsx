'use client';

import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';

export interface ReasonButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** The reason the button is off. Shown in the tooltip; never empty here (Button only renders this with a reason). */
  reason: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** A button that is off for a reason: focusable, `aria-disabled`, does nothing when pressed, and says why in a tooltip. */
export function ReasonButton(_props: ReasonButtonProps): never {
  throw new Error('not implemented');
}
