import Link from 'next/link';
import type {
  AnchorHTMLAttributes,
  ComponentProps,
  ButtonHTMLAttributes,
  ReactNode,
  Ref,
} from 'react';

import styles from './button.module.css';
import { linkKind } from './link-kind';
import { ReasonButton } from './reason-button';

type Variant = 'primary' | 'secondary' | 'tertiary' | 'ghost';
type Size = 'small' | 'medium' | 'large';

interface Look {
  variant?: Variant | undefined;
  size?: Size | undefined;
}

function classes({ variant = 'primary', size = 'medium' }: Look, extra?: string): string {
  return [styles.button, styles[variant], styles[size], extra].filter(Boolean).join(' ');
}

/** Figma Button: Primary / Secondary / Tertiary / Ghost, Small 34 / Medium 40 / Large 48. */
export function Button({
  variant,
  size,
  className,
  type = 'button',
  disabledReason,
  activity,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> &
  Look & {
    ref?: Ref<HTMLButtonElement>;
    /**
     * Blocks the button for now and says why in a tooltip. The button stays focusable and carries `aria-disabled`,
     * so keyboard and screen-reader users reach the reason; its `onClick` and form submit do not run. Wins over
     * `disabled`. Use `disabled` alone when no reason is worth giving.
     */
    disabledReason?: ReactNode;
    /** Stable data-activity code for passive telemetry (only captured while diagnostics is enabled). */
    activity?: string | undefined;
  }) {
  const cls = classes({ variant, size }, className);
  const dataActivity = activity ? { 'data-activity': activity } : {};
  if (disabledReason !== undefined && disabledReason !== null && disabledReason !== '') {
    return <ReasonButton {...rest} type={type} className={cls} {...dataActivity} reason={disabledReason} />;
  }
  return <button type={type} className={cls} {...rest} {...dataActivity} />;
}

type LinkRest = Omit<ComponentProps<typeof Link>, 'href' | 'className' | 'prefetch'>;

/**
 * A link that looks like a button. An internal page path goes through `next/link` without a
 * prefetch (the targets are dynamic pages, so a prefetch only costs a request). Route-handler
 * targets (/auth/login, PDFs, exports), downloads, new-tab and external links stay plain anchors,
 * because the router would fetch a handler twice and a prefetch of /auth/login would start a login.
 * `native` forces the plain anchor.
 */
export function LinkButton({
  variant,
  size,
  className,
  native,
  href,
  activity,
  ...rest
}: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> &
  Look & { href: string; native?: boolean; activity?: string | undefined }) {
  const cls = classes({ variant, size }, className);
  const dataActivity = activity ? { 'data-activity': activity } : {};
  if (linkKind({ href, download: rest.download, target: rest.target, native }) === 'router') {
    // Anchor props are a subset of Link's; exactOptionalPropertyTypes only objects to the `undefined`s.
    return (
      <Link
        href={href}
        prefetch={false}
        className={cls}
        {...(rest as LinkRest)}
        {...dataActivity}
      />
    );
  }
  return <a href={href} className={cls} {...rest} {...dataActivity} />;
}
