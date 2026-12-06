'use client';

import { useId, type ButtonHTMLAttributes, type MouseEvent, type ReactNode, type Ref } from 'react';

import { Tooltip } from './tooltip';

export interface ReasonButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** The reason the button is off. Shown in the tooltip; never empty here (Button only renders this with a reason). */
  reason: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** A button that is off for a reason: focusable, `aria-disabled`, does nothing when pressed, and says why in a tooltip. */
export function ReasonButton(props: ReasonButtonProps) {
  // A blocked button is never natively disabled (it could not show its reason) and never runs its action.
  const {
    reason,
    disabled: _disabled,
    onClick: _onClick,
    type = 'button',
    'aria-describedby': describedBy,
    ...rest
  } = props;
  const reasonId = useId();
  // An aria-disabled button still fires click and still submits its form; this stops both.
  const block = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  };
  // The bubble opens only on hover or keyboard focus. The reason is also a permanent description, so a screen reader
  // hears it however focus arrives (a skip link, a script, its own cursor). It sits inside the button so the button
  // stays one element (an outer `asChild` trigger can still slot onto it); a `hidden` node is left out of the
  // button's name but still counts as the description `aria-describedby` points at.
  return (
    <Tooltip content={reason} describedElsewhere>
      <button
        {...rest}
        type={type}
        aria-disabled="true"
        aria-describedby={describedBy ? `${describedBy} ${reasonId}` : reasonId}
        onClick={block}
      >
        {rest.children}
        <span id={reasonId} hidden>
          {reason}
        </span>
      </button>
    </Tooltip>
  );
}
