'use client';

import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import {
  createContext,
  useCallback,
  useContext,
  useId,
  useState,
  type ElementType,
  type FocusEvent,
  type HTMLAttributes,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from 'react';

import styles from './tooltip.module.css';

/** Delay before the first tooltip opens. Neighbours open instantly while one is already showing. */
export const TOOLTIP_OPEN_DELAY_MS = 300;

/** Gap between the trigger and the bubble, and the margin kept to the viewport edge. */
const TOOLTIP_OFFSET = 8;
const TOOLTIP_VIEWPORT_PADDING = 8;

/** Keys that move focus. A focus that follows one of them is keyboard navigation, so the tooltip opens at once. */
const FOCUS_KEYS: ReadonlySet<string> = new Set([
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
]);

let focusFromKeyboard = false;

// Radix opens the bubble on every focus that does not follow a press on the trigger itself, so a dialog
// that hands focus back to its trigger (after Escape, Enter or a click) would leave a bubble showing.
// Remember how focus last moved: only a focus-moving key counts as keyboard navigation.
if (typeof document !== 'undefined') {
  document.addEventListener(
    'keydown',
    (event) => {
      focusFromKeyboard = FOCUS_KEYS.has(event.key);
    },
    true,
  );
  document.addEventListener(
    'pointerdown',
    () => {
      focusFromKeyboard = false;
    },
    true,
  );
}

const ProviderContext = createContext(false);

type AnyHandler = (...args: unknown[]) => unknown;

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === 'function') ref(value);
  else if (ref) ref.current = value;
}

/**
 * Sits between Radix's trigger and a child whose name the hint repeats. Radix's Slot (react-slot 1.5.0) joins the
 * child's `aria-describedby` with the bubble's id instead of letting the child's value win, so the name would be read
 * twice. This slots every trigger prop onto the child the way Slot does (the child's handler runs first, then Radix's;
 * classes and styles combine; both refs get the element) and drops only Radix's `aria-describedby`.
 */
function OwnDescription({
  ref,
  children,
  'aria-describedby': _bubble,
  ...triggerProps
}: Record<string, unknown> & { ref?: Ref<HTMLElement>; children: ReactElement }) {
  const childProps = children.props as Record<string, unknown> & { ref?: Ref<HTMLElement> };
  const childRef = childProps.ref;
  const composedRef = useCallback(
    (node: HTMLElement | null) => {
      assignRef(ref, node);
      assignRef(childRef, node);
    },
    [ref, childRef],
  );
  const merged: Record<string, unknown> = { ...triggerProps };
  for (const [name, own] of Object.entries(childProps)) {
    const theirs = triggerProps[name];
    if (name === 'children' || name === 'ref') continue;
    if (/^on[A-Z]/.test(name)) {
      // As Slot: both run (the child's first); a handler the child leaves undefined keeps the trigger's.
      merged[name] =
        typeof own === 'function' && typeof theirs === 'function'
          ? (...args: unknown[]) => {
              const result = (own as AnyHandler)(...args);
              (theirs as AnyHandler)(...args);
              return result;
            }
          : (own ?? theirs);
    } else if (name === 'className') {
      merged[name] = [theirs, own].filter(Boolean).join(' ');
    } else if (name === 'style') {
      merged[name] = { ...(theirs as object | undefined), ...(own as object | undefined) };
    } else {
      merged[name] = own;
    }
  }
  merged['aria-describedby'] = childProps['aria-describedby'];
  const Element = children.type as ElementType;
  return (
    <Element {...merged} ref={composedRef}>
      {childProps.children as ReactNode}
    </Element>
  );
}

/**
 * Shares the open delay between tooltips: once one is showing, moving to a neighbour opens its tooltip
 * at once. Mount it once near the root. A `Tooltip` outside any provider wraps itself in one, so it
 * still works, it just does not share the warm-up with its neighbours.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <ProviderContext value={true}>
      <TooltipPrimitive.Provider delayDuration={TOOLTIP_OPEN_DELAY_MS} skipDelayDuration={400}>
        {children}
      </TooltipPrimitive.Provider>
    </ProviderContext>
  );
}

export interface TooltipProps extends Omit<HTMLAttributes<HTMLElement>, 'content' | 'children'> {
  /** Passed on to the child, so a Tooltip can sit directly inside another `asChild` trigger (a dialog or popover trigger). */
  ref?: Ref<HTMLButtonElement>;
  /** The hint. Short text; leave it out (or empty) to render the child with no tooltip. */
  content: ReactNode;
  /** Exactly one element that takes a ref and DOM props (a button, a link, a span). It receives the hover and focus handlers. */
  children: ReactElement;
  /** Preferred side; the bubble flips when there is no room. Default `top`. */
  side?: 'top' | 'right' | 'bottom' | 'left';
  /** Alignment along that side. Default `center`. */
  align?: 'start' | 'center' | 'end';
  /**
   * For a button whose only job is to show this hint (the info button of a field). A press (tap, click, Enter or
   * Space) opens the bubble, the next press closes it; a press elsewhere, Escape or moving focus away also closes
   * it. Hover and keyboard focus still open it as usual. Leave it off for buttons that do something.
   */
  openOnPress?: boolean;
}

/**
 * The design-system hover hint. Use it instead of the `title` attribute, which the browser draws in its
 * own style, with no keyboard access and a long delay (lint blocks `title` on DOM elements).
 *
 * Opens on hover after a short delay and at once on keyboard focus; Escape closes it. It opens at once
 * when the keyboard moves focus to the trigger, never when a click or a closing dialog puts focus there.
 * The bubble is linked to the trigger with `aria-describedby` while it is open, so a screen reader hears
 * it. A button that is blocked for now uses `<Button disabledReason=...>`: a native `disabled` button gets
 * no pointer or focus events, so it could never show its reason.
 *
 * The hint must never be the only place a control's name or an essential fact lives: touch screens have
 * no hover. An icon button still needs its own `aria-label`.
 */
export function Tooltip({
  content,
  children,
  side = 'top',
  align = 'center',
  openOnPress = false,
  ...triggerProps
}: TooltipProps) {
  const hasProvider = useContext(ProviderContext);
  // No content: keep the same tree (so the child still gets a parent trigger's props merged) but never open.
  const empty = content === null || content === undefined || content === false || content === '';
  // Press-to-open state; the hooks always run, the state is read only when `openOnPress` is on.
  const [pressedOpen, setPressedOpen] = useState(false);
  const pressId = useId();
  // A hint that repeats the trigger's name is not linked as its description, so it is not read twice.
  const childProps = children.props as { 'aria-label'?: unknown; children?: unknown };
  const duplicate =
    typeof content === 'string' &&
    (content === childProps['aria-label'] || content === childProps.children);
  const child = duplicate ? <OwnDescription>{children}</OwnDescription> : children;
  const rootProps = empty
    ? { open: false }
    : openOnPress
      ? { open: pressedOpen, onOpenChange: setPressedOpen }
      : {};
  const pressProps = openOnPress
    ? {
        'data-press-tooltip': pressId,
        onPointerDown: (event: PointerEvent<HTMLElement>) => {
          triggerProps.onPointerDown?.(event);
          // Stops Radix closing the bubble on press, so the click below decides.
          event.preventDefault();
        },
        onClick: (event: MouseEvent<HTMLElement>) => {
          triggerProps.onClick?.(event);
          event.preventDefault();
          setPressedOpen((open) => !open);
        },
      }
    : {};
  const contentProps = openOnPress
    ? {
        // The open bubble treats a press on its own trigger as a press outside and would close, and the
        // click right after would open it again. Let the trigger's own click decide.
        onPointerDownOutside: (event: { target: EventTarget | null; preventDefault(): void }) => {
          const target = event.target;
          if (target instanceof Element && target.closest(`[data-press-tooltip="${pressId}"]`)) {
            event.preventDefault();
          }
        },
      }
    : {};
  const tooltip = (
    <TooltipPrimitive.Root {...rootProps}>
      <TooltipPrimitive.Trigger
        asChild
        {...triggerProps}
        onFocus={(event: FocusEvent<HTMLElement>) => {
          triggerProps.onFocus?.(event);
          // Radix skips its own open-on-focus when the default is prevented.
          if (!focusFromKeyboard) event.preventDefault();
        }}
        {...pressProps}
      >
        {child}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          className={styles.content}
          side={side}
          align={align}
          sideOffset={TOOLTIP_OFFSET}
          collisionPadding={TOOLTIP_VIEWPORT_PADDING}
          {...contentProps}
        >
          {content}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
  return hasProvider ? (
    tooltip
  ) : (
    <TooltipPrimitive.Provider delayDuration={TOOLTIP_OPEN_DELAY_MS} skipDelayDuration={400}>
      {tooltip}
    </TooltipPrimitive.Provider>
  );
}
