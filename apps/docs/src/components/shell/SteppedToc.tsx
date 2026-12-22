'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TocHeading } from '@/lib/docs-schema';
import styles from './shell.module.css';

export interface SteppedTocProps {
  headings: TocHeading[];
  appRoute?: string | undefined;
}

interface ItemMetric {
  id: string;
  top: number;
  bottom: number;
  x: number;
}

interface RailGeometry {
  pathD: string;
  height: number;
  items: ItemMetric[];
}

const X_H2 = 1.5;
const X_H3 = 12.5;
const ELBOW_PX = 6;

function buildSteppedPath(items: ItemMetric[]): string {
  if (items.length === 0) return '';
  const first = items[0];
  if (!first) return '';

  const cmds: string[] = [`M ${first.x} ${first.top}`, `L ${first.x} ${first.bottom}`];

  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const curr = items[i];
    if (!prev || !curr) continue;

    if (prev.x === curr.x) {
      cmds.push(`L ${curr.x} ${curr.bottom}`);
    } else {
      const gap = Math.max(0, curr.top - prev.bottom);
      const midTop = prev.bottom + Math.max(0, (gap - ELBOW_PX) / 2);
      const midBot = Math.min(curr.top, midTop + ELBOW_PX);
      cmds.push(`L ${prev.x} ${midTop}`);
      cmds.push(`L ${curr.x} ${midBot}`);
      cmds.push(`L ${curr.x} ${curr.bottom}`);
    }
  }

  return cmds.join(' ');
}

export function SteppedToc({ headings, appRoute }: SteppedTocProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const linkRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());
  const [activeIds, setActiveIds] = useState<string[]>(() => {
    const first = headings[0];
    return first ? [first.id] : [];
  });
  const [geometry, setGeometry] = useState<RailGeometry>({ pathD: '', height: 0, items: [] });

  const headingIds = useMemo(() => headings.map((h) => h.id), [headings]);

  const measureRail = useCallback(() => {
    const listEl = listRef.current;
    if (!listEl || headings.length === 0) {
      setGeometry((prev) =>
        prev.items.length === 0 && prev.height === 0 ? prev : { pathD: '', height: 0, items: [] },
      );
      return;
    }

    const listRect = listEl.getBoundingClientRect();
    if (listRect.height === 0) return;

    const items: ItemMetric[] = [];

    for (const heading of headings) {
      const linkEl = linkRefs.current.get(heading.id);
      if (!linkEl) continue;
      const rect = linkEl.getBoundingClientRect();
      const top = Math.max(0, rect.top - listRect.top + 3);
      const bottom = Math.max(top + 8, rect.bottom - listRect.top - 3);
      items.push({
        id: heading.id,
        top,
        bottom,
        x: heading.depth === 3 ? X_H3 : X_H2,
      });
    }

    const nextPathD = buildSteppedPath(items);
    const nextHeight = listRect.height;

    setGeometry((prev) => {
      if (
        prev.pathD === nextPathD &&
        Math.abs(prev.height - nextHeight) < 0.5 &&
        prev.items.length === items.length
      ) {
        return prev;
      }
      return { pathD: nextPathD, height: nextHeight, items };
    });
  }, [headings]);

  useLayoutEffect(() => {
    measureRail();
  }, [measureRail]);

  useEffect(() => {
    let rafId: number | null = null;
    const scheduleMeasure = () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        measureRail();
      });
    };

    const listEl = listRef.current;
    const observer =
      listEl && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleMeasure) : null;
    if (observer && listEl) observer.observe(listEl);

    window.addEventListener('resize', scheduleMeasure);

    let cancelled = false;
    if (typeof document !== 'undefined' && 'fonts' in document) {
      void document.fonts.ready.then(() => {
        if (!cancelled) scheduleMeasure();
      });
    }

    return () => {
      cancelled = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [measureRail]);

  // Track multi-active visible headings via IntersectionObserver per spec.
  useEffect(() => {
    if (headingIds.length === 0) {
      setActiveIds([]);
      return;
    }

    setActiveIds((prev) => {
      const valid = prev.filter((id) => headingIds.includes(id));
      return valid.length > 0 ? valid : headingIds[0] ? [headingIds[0]] : [];
    });

    const visibleSet = new Set<string>();

    const updateFromVisible = () => {
      if (visibleSet.size > 0) {
        const ordered = headingIds.filter((id) => visibleSet.has(id));
        if (ordered.length > 0) {
          setActiveIds(ordered);
          return;
        }
      }

      // Fallback when scrolling between headings: keep the last heading above the trigger band active.
      const triggerY = 120;
      let candidate = headingIds[0];
      for (const id of headingIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= triggerY) {
          candidate = id;
        } else {
          break;
        }
      }
      if (candidate) setActiveIds([candidate]);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id;
          if (!id) continue;
          if (entry.isIntersecting) {
            visibleSet.add(id);
          } else {
            visibleSet.delete(id);
          }
        }
        updateFromVisible();
      },
      {
        rootMargin: '-80px 0px -65% 0px',
        threshold: [0, 1],
      },
    );

    for (const id of headingIds) {
      const target = document.getElementById(id);
      if (target) observer.observe(target);
    }

    updateFromVisible();

    return () => observer.disconnect();
  }, [headingIds]);

  const activeSet = useMemo(() => new Set(activeIds), [activeIds]);

  const thumb = useMemo(() => {
    if (geometry.items.length === 0 || activeSet.size === 0 || geometry.height <= 0) {
      return { top: 0, bottomInset: 0, active: false };
    }
    let minTop = Number.POSITIVE_INFINITY;
    let maxBottom = 0;
    for (const item of geometry.items) {
      if (activeSet.has(item.id)) {
        minTop = Math.min(minTop, item.top);
        maxBottom = Math.max(maxBottom, item.bottom);
      }
    }
    if (!Number.isFinite(minTop) || maxBottom <= minTop) {
      return { top: 0, bottomInset: 0, active: false };
    }
    // 1px allowance preserves rounded stroke caps at top/bottom ends.
    return {
      top: Math.max(0, minTop - 1),
      bottomInset: Math.max(0, geometry.height - maxBottom - 1),
      active: true,
    };
  }, [geometry.items, geometry.height, activeSet]);

  if (headings.length === 0) return null;

  const handleBackToTop = () => {
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: prefersReduced ? 'auto' : 'smooth' });
  };

  return (
    <aside className={styles.tocAside} aria-label="On this page">
      <div className={styles.tocHeading}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M2.5 4H13.5M2.5 8H10.5M2.5 12H12"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
        <span>On this page</span>
      </div>

      <nav className={styles.tocTrackWrap} aria-label="Page sections">
        {geometry.pathD && (
          <>
            <svg
              className={styles.tocSvg}
              width="18"
              height={Math.max(geometry.height, 1)}
              viewBox={`0 0 18 ${Math.max(geometry.height, 1)}`}
              aria-hidden="true"
            >
              <path
                d={geometry.pathD}
                fill="none"
                stroke="var(--border-default)"
                strokeWidth={1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <svg
              className={styles.tocSvgActive}
              width="18"
              height={Math.max(geometry.height, 1)}
              viewBox={`0 0 18 ${Math.max(geometry.height, 1)}`}
              aria-hidden="true"
              style={{
                clipPath: thumb.active
                  ? `inset(${thumb.top}px 0 ${thumb.bottomInset}px 0)`
                  : 'inset(0 0 100% 0)',
                opacity: thumb.active ? 1 : 0,
              }}
            >
              <path
                d={geometry.pathD}
                fill="none"
                stroke="var(--action-primary)"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </>
        )}

        <ul ref={listRef} className={styles.tocList}>
          {headings.map((heading) => {
            const isActive = activeSet.has(heading.id);
            return (
              <li key={heading.id} className={styles.tocItem}>
                <a
                  ref={(node) => {
                    if (node) {
                      linkRefs.current.set(heading.id, node);
                    } else {
                      linkRefs.current.delete(heading.id);
                    }
                  }}
                  href={`#${heading.id}`}
                  aria-current={isActive ? 'location' : undefined}
                  onClick={() => setActiveIds([heading.id])}
                  className={`${styles.tocLink} ${heading.depth === 3 ? styles.tocLinkNested : ''} ${
                    isActive ? styles.tocLinkActive : ''
                  }`}
                >
                  {heading.title}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className={styles.tocFooter}>
        {appRoute && (
          <span className={styles.tocAction} title="Workspace route">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M9.5 2.5H13.5V6.5M13.5 2.5L7 9M6.5 3.5H3.5C2.95 3.5 2.5 3.95 2.5 4.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H11.5C12.05 13.5 12.5 13.05 12.5 12.5V9.5"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <code>{appRoute}</code>
          </span>
        )}
        <button type="button" className={styles.tocAction} onClick={handleBackToTop}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M8 13V3.5M4 7.5L8 3.5L12 7.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span>Back to top</span>
        </button>
      </div>
    </aside>
  );
}
