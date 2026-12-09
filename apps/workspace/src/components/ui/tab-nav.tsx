'use client';

import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';

import styles from './tabs.module.css';
import navStyles from './tab-nav.module.css';
import { useScrollEdge } from './use-scroll-edge';

type TabNavItem = { href: string; label: ReactNode };

/** Use for sections with distinct URLs. Local panels use Tabs. Lower tab strips opt out of sticking. */
export function TabNav({
  label,
  items,
  activeHref,
  sticky = true,
  className,
}: {
  label: string;
  items: readonly TabNavItem[];
  activeHref: string;
  sticky?: boolean;
  className?: string | undefined;
}) {
  const ref = useRef<HTMLElement>(null);
  useScrollEdge(ref);
  useEffect(() => {
    const node = ref.current;
    const active = node?.querySelector('[aria-current="page"]');
    if (!node || !active) return;
    const bounds = node.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.right > bounds.right - 24) {
      node.scrollLeft += item.right - bounds.right + 24;
    } else if (item.left < bounds.left) {
      node.scrollLeft += item.left - bounds.left;
    }
  }, [activeHref]);
  useEffect(() => {
    const node = ref.current;
    if (!node || !sticky) return;
    const update = () => {
      const top = parseFloat(getComputedStyle(node).top) || 0;
      node.toggleAttribute('data-stuck', node.getBoundingClientRect().top <= top + 1);
    };
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      node.removeAttribute('data-stuck');
    };
  }, [sticky]);

  return (
    <nav
      ref={ref}
      className={[styles.list, navStyles.nav, className].filter(Boolean).join(' ')}
      data-sticky-tab={sticky ? '' : undefined}
      aria-label={label}
    >
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={item.href === activeHref ? 'page' : undefined}
          className={styles.tab}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
