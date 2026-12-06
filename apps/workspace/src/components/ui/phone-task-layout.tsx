import type { ReactNode } from 'react';

export interface PhoneTaskLayoutProps {
  title: string;
  backHref?: string | undefined;
  primaryAction: ReactNode;
  children: ReactNode;
}

/**
 * A one-task screen sized for a phone: a back link and the title on top, the body, and the primary action in a bar
 * that sticks to the bottom of the screen (on wider screens it sits under the body, aligned to the end).
 */
export function PhoneTaskLayout(_props: PhoneTaskLayoutProps): React.JSX.Element {
  throw new Error('not implemented');
}
