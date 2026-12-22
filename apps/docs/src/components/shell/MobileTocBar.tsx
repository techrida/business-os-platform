'use client';

import * as Popover from '@radix-ui/react-popover';
import { useEffect, useMemo, useState } from 'react';
import type { TocHeading } from '@/lib/docs-schema';
import styles from './shell.module.css';

export interface MobileTocBarProps {
  headings: TocHeading[];
}

export function MobileTocBar({ headings }: MobileTocBarProps) {
  const [open, setOpen] = useState(false);
  const [currentId, setCurrentId] = useState<string>(() => headings[0]?.id ?? '');

  const headingIds = useMemo(() => headings.map((h) => h.id), [headings]);

  useEffect(() => {
    if (headingIds.length === 0) {
      setCurrentId('');
      setOpen(false);
      return;
    }

    setCurrentId((prev) => (prev && headingIds.includes(prev) ? prev : (headingIds[0] ?? '')));

    const visibleSet = new Set<string>();

    const getTriggerY = () => {
      const barHeight = 44;
      const headerHeight = window.innerWidth >= 768 ? 64 : 56;
      return headerHeight + barHeight + 28;
    };

    const syncCurrent = () => {
      if (visibleSet.size > 0) {
        const firstVisible = headingIds.find((id) => visibleSet.has(id));
        if (firstVisible) {
          setCurrentId(firstVisible);
          return;
        }
      }

      const triggerY = getTriggerY();
      let candidate = headingIds[0] ?? '';
      for (const id of headingIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= triggerY) {
          candidate = id;
        } else {
          break;
        }
      }
      if (candidate) setCurrentId(candidate);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id;
          if (!id) continue;
          if (entry.isIntersecting) visibleSet.add(id);
          else visibleSet.delete(id);
        }
        syncCurrent();
      },
      { rootMargin: '-108px 0px -65% 0px', threshold: [0, 1] },
    );

    for (const id of headingIds) {
      const target = document.getElementById(id);
      if (target) observer.observe(target);
    }

    syncCurrent();
    return () => observer.disconnect();
  }, [headingIds]);

  if (headings.length === 0) return null;

  const currentHeading = headings.find((h) => h.id === currentId) ?? headings[0];

  return (
    <div className={styles.mobileTocBar}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button type="button" className={styles.mobileTocTrigger}>
            <span className={styles.mobileTocLabelGroup}>
              <span className={styles.mobileTocPrefix}>On this page</span>
              <span className={styles.mobileTocSep} aria-hidden="true">
                ·
              </span>
              <span className={styles.mobileTocCurrent}>{currentHeading?.title ?? 'Overview'}</span>
            </span>
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
              className={styles.mobileTocChevron}
            >
              <path
                d="M4 6L8 10L12 6"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </Popover.Trigger>

        <Popover.Portal>
          <Popover.Content
            className={styles.mobileTocPopover}
            side="bottom"
            align="start"
            sideOffset={4}
            collisionPadding={12}
          >
            <nav aria-label="On this page sections">
              <ul className={styles.mobileTocList}>
                {headings.map((heading) => {
                  const isActive = heading.id === currentId;
                  return (
                    <li key={heading.id}>
                      <a
                        href={`#${heading.id}`}
                        aria-current={isActive ? 'location' : undefined}
                        className={`${styles.mobileTocLink} ${
                          heading.depth === 3 ? styles.mobileTocLinkNested : ''
                        } ${isActive ? styles.mobileTocLinkActive : ''}`}
                        onClick={() => {
                          setCurrentId(heading.id);
                          setOpen(false);
                        }}
                      >
                        {heading.title}
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
