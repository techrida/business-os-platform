'use client';

import { useEffect, useRef, type ReactNode } from 'react';

import styles from './floating-action-bar.module.css';
import { useScrollEdge } from './use-scroll-edge';

/**
 * The slot retains its inline dimensions when the actual controls float. Unlike a sticky child
 * of a short page header, the bar can stay visible for the full page without reparenting buttons
 * (and therefore losing form association, focus or dialog state).
 */
export function FloatingActionBar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string | undefined;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  useScrollEdge(controls);

  useEffect(() => {
    const anchor = slot.current;
    const panel = bar.current;
    const header = document.querySelector<HTMLElement>('[data-shell-header]');
    const page = anchor?.closest('main');
    if (!anchor || !panel || !header || !page) return;

    let lastPageWidth = 0;
    const release = () => {
      panel.removeAttribute('data-floating');
      anchor.style.removeProperty('min-height');
      anchor.style.removeProperty('width');
    };

    const update = () => {
      const pageRect = page.getBoundingClientRect();
      // A viewport/sidebar resize can change the inline slot's natural width. Measure it afresh.
      if (pageRect.width !== lastPageWidth) {
        release();
        lastPageWidth = pageRect.width;
      }
      const origin = anchor.getBoundingClientRect();
      let top = header.getBoundingClientRect().bottom;
      // Primary tabs have a higher stacking level. Reserve their full current height, even
      // while the tab strip is approaching the header or animating to its compact form.
      const tabs = document.querySelector<HTMLElement>('[data-sticky-tab]');
      if (tabs) {
        const rect = tabs.getBoundingClientRect();
        top += rect.height;
      }
      const height = panel.offsetHeight;
      const floating =
        origin.top <= top &&
        origin.width > 0 &&
        !!controls.current?.childElementCount &&
        height > 0 &&
        pageRect.bottom > top + height + 8 &&
        (!tabs || tabs.getBoundingClientRect().top <= header.getBoundingClientRect().bottom + 1);

      if (floating) {
        anchor.style.minHeight = `${height}px`;
        anchor.style.width = `${origin.width}px`;
        panel.style.setProperty('--action-top', `${top + 8}px`);
        panel.style.setProperty('--action-left', `${origin.left}px`);
        panel.style.setProperty('--action-width', `${origin.width}px`);
      } else {
        release();
      }
      panel.toggleAttribute('data-floating', floating);
    };

    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(anchor);
    observer?.observe(panel);
    observer?.observe(page);
    observer?.observe(header);
    const tabs = document.querySelector('[data-sticky-tab]');
    if (tabs) observer?.observe(tabs);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      observer?.disconnect();
      release();
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  return (
    <div ref={slot} className={styles.slot}>
      <div ref={bar} className={styles.bar}>
        <div ref={controls} className={[styles.controls, className].filter(Boolean).join(' ')}>
          {children}
        </div>
      </div>
    </div>
  );
}
