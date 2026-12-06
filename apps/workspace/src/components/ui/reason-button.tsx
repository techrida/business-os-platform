'use client';

import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';

import { Tooltip } from './tooltip';

export interface ReasonButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** The reason the button is off. Shown in the tooltip; never empty here (Button only renders this with a reason). */
  reason: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** A button that is off for a reason: focusable, `aria-disabled`, does nothing when pressed, and says why in a tooltip. */
export function ReasonButton(props: ReasonButtonProps) {
  // A blocked button is never natively disabled (it could not show its reason) and never runs its action.
  const { reason, disabled: _disabled, onClick: _onClick, type = 'button', ...rest } = props;
  // An aria-disabled button still fires click and still submits its form; this stops both.
  const block = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };
  return (
    <Tooltip content={reason}>
      <button {...rest} type={type} aria-disabled="true" onClick={block} />
    </Tooltip>
  );
}
