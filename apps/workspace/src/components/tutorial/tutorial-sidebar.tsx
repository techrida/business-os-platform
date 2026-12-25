'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

import styles from './tutorial-sidebar.module.css';
import type { GuidePayload, TutorialApp, TutorialCalloutTone, TutorialStep } from './types';

export const TUTORIAL_SIDEBAR_STORAGE_KEY = 'bos-tutorial-sidebar-width';
export const TUTORIAL_SIDEBAR_MIN_WIDTH = 320;
export const TUTORIAL_SIDEBAR_MAX_WIDTH = 640;
export const TUTORIAL_SIDEBAR_DEFAULT_WIDTH = 400;
const KEYBOARD_RESIZE_STEP = 20;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return TUTORIAL_SIDEBAR_DEFAULT_WIDTH;
  return Math.min(TUTORIAL_SIDEBAR_MAX_WIDTH, Math.max(TUTORIAL_SIDEBAR_MIN_WIDTH, width));
}

function readStoredWidth(): number {
  try {
    if (typeof window === 'undefined') return TUTORIAL_SIDEBAR_DEFAULT_WIDTH;
    const raw = window.localStorage.getItem(TUTORIAL_SIDEBAR_STORAGE_KEY);
    if (raw === null) return TUTORIAL_SIDEBAR_DEFAULT_WIDTH;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return TUTORIAL_SIDEBAR_DEFAULT_WIDTH;
    return clampSidebarWidth(parsed);
  } catch {
    return TUTORIAL_SIDEBAR_DEFAULT_WIDTH;
  }
}

function persistWidth(width: number): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(TUTORIAL_SIDEBAR_STORAGE_KEY, String(width));
    }
  } catch {
    // Storage can be unavailable (private mode, quota); the width still works for this mount.
  }
}

function hasDemoVideo(guide: GuidePayload): boolean {
  return Boolean(guide.demo?.webmSrc || guide.demo?.mp4Src);
}

function TutorialIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 7v14" />
      <path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

const CALLOUT_TONE_CLASS: Record<TutorialCalloutTone, string> = {
  info: styles.toneInfo ?? '',
  warning: styles.toneWarning ?? '',
  success: styles.toneSuccess ?? '',
  error: styles.toneError ?? '',
};

function StepAccordion({
  step,
  index,
  open,
  onToggle,
}: {
  step: TutorialStep;
  index: number;
  open: boolean;
  onToggle: () => void;
}) {
  const bodyId = `tutorial-step-${step.id || index}`;
  const headerId = `${bodyId}-header`;
  const shot = step.shot;
  const annotations = shot?.annotations ?? [];

  return (
    <li className={styles.step} data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        id={headerId}
        className={styles.stepHeader}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={onToggle}
      >
        <span className={styles.stepTitle}>{`Step ${index + 1}: ${step.title}`}</span>
        <span className={styles.stepChevron} aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <div id={bodyId} className={styles.stepBody} role="region" aria-labelledby={headerId}>
          <p className={styles.stepSummary}>{step.summary}</p>
          {step.callout ? (
            <div
              className={`${styles.callout} ${CALLOUT_TONE_CLASS[step.callout.tone] ?? ''}`}
              data-tone={step.callout.tone}
            >
              {step.callout.title ? (
                <p className={styles.calloutTitle}>{step.callout.title}</p>
              ) : null}
              <p className={styles.calloutBody}>{step.callout.body}</p>
            </div>
          ) : null}
          {shot ? (
            <figure className={styles.shot}>
              <div className={styles.shotFrame}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a same-origin authenticated media proxy; next/image cannot optimise it */}
                <img className={styles.shotImage} src={shot.src} alt={shot.alt} loading="lazy" />
                {annotations.map((annotation, annotationIndex) => {
                  const badge = annotation.stepNumber ?? annotationIndex + 1;
                  return (
                    <span
                      key={annotation.id || annotationIndex}
                      className={styles.annotation}
                      data-annotation-id={annotation.id}
                      aria-label={annotation.label}
                      style={{
                        left: `${annotation.xPct}%`,
                        top: `${annotation.yPct}%`,
                        width: `${annotation.wPct}%`,
                        height: `${annotation.hPct}%`,
                      }}
                    >
                      <span className={styles.annotationBadge} aria-hidden="true">
                        {badge}
                      </span>
                    </span>
                  );
                })}
              </div>
              {shot.caption ? (
                <figcaption className={styles.caption}>{shot.caption}</figcaption>
              ) : null}
            </figure>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function GuideView({
  guide,
  openStepIndex,
  onToggleStep,
}: {
  guide: GuidePayload;
  openStepIndex: number | null;
  onToggleStep: (index: number) => void;
}) {
  const demo = guide.demo;
  const demoHasVideo = hasDemoVideo(guide);
  const steps = guide.steps ?? [];
  const blockedIssues = guide.blockedIssues ?? [];
  const docsHref = guide.docsUrl;

  return (
    <div className={styles.guide}>
      <div className={styles.guideHeader}>
        <h2 className={styles.guideTitle}>{guide.title}</h2>
        <p className={styles.guideDescription}>{guide.description}</p>
      </div>

      {demoHasVideo && demo ? (
        <figure className={styles.demo}>
          <video
            className={styles.video}
            controls
            playsInline
            preload="metadata"
            poster={demo.posterSrc}
          >
            {demo.webmSrc ? <source src={demo.webmSrc} type="video/webm" /> : null}
            {demo.mp4Src ? <source src={demo.mp4Src} type="video/mp4" /> : null}
          </video>
          {demo.caption ? <figcaption className={styles.caption}>{demo.caption}</figcaption> : null}
        </figure>
      ) : null}

      {steps.length > 0 ? (
        <ol className={styles.steps}>
          {steps.map((step, index) => (
            <StepAccordion
              key={step.id || index}
              step={step}
              index={index}
              open={openStepIndex === index}
              onToggle={() => onToggleStep(index)}
            />
          ))}
        </ol>
      ) : null}

      {blockedIssues.length > 0 ? (
        <section className={styles.commonIssues} aria-label="Common issues">
          <h3 className={styles.sectionTitle}>Common issues</h3>
          <div className={styles.issues}>
            {blockedIssues.map((issue, index) => (
              <details key={`${issue.question}-${index}`} className={styles.issue}>
                <summary className={styles.issueQuestion}>{issue.question}</summary>
                <p className={styles.issueAnswer}>{issue.answer}</p>
              </details>
            ))}
          </div>
        </section>
      ) : null}

      {docsHref ? (
        <footer className={styles.footer}>
          <a className={styles.docsLink} href={docsHref} target="_blank" rel="noopener noreferrer">
            Full docs ↗
          </a>
        </footer>
      ) : null}
    </div>
  );
}

function FlowsPanel({
  guides,
  onSelect,
}: {
  guides: GuidePayload[];
  onSelect: (index: number) => void;
}) {
  return (
    <ul className={styles.flowList}>
      {guides.map((guide, index) => (
        <li key={guide.slug} className={styles.flowItem}>
          <button
            type="button"
            className={styles.flowButton}
            data-guide-slug={guide.slug}
            onClick={() => onSelect(index)}
          >
            <span className={styles.flowTitle}>{guide.title}</span>
            <span className={styles.flowDescription}>{guide.description}</span>
            {guide.estimatedMinutes !== undefined || hasDemoVideo(guide) ? (
              <span className={styles.flowMeta}>
                {guide.estimatedMinutes !== undefined ? (
                  <span className={styles.metaBadge}>{`${guide.estimatedMinutes} min`}</span>
                ) : null}
                {hasDemoVideo(guide) ? <span className={styles.videoBadge}>Video</span> : null}
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

type ActiveTab = 'flows' | 'guide';

export function TutorialSidebar({ app = 'workspace' }: { app?: TutorialApp } = {}) {
  const pathname = usePathname() ?? '/';
  const searchParams = useSearchParams();
  const view = searchParams.get('view') ?? '';
  const routeKey = view.length > 0 ? `${pathname}?view=${view}` : pathname;

  const [loaded, setLoaded] = useState<{ key: string; guides: GuidePayload[] } | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('flows');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [openStepIndex, setOpenStepIndex] = useState<number | null>(0);
  const [width, setWidth] = useState(() => readStoredWidth());
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);
  const flowsTabRef = useRef<HTMLButtonElement | null>(null);
  const guideTabRef = useRef<HTMLButtonElement | null>(null);

  const guides = loaded?.key === routeKey ? loaded.guides : [];

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const query = new URLSearchParams({ route: pathname });
    if (view.length > 0) query.set('view', view);

    const commit = (nextGuides: GuidePayload[]) => {
      if (cancelled) return;
      setLoaded({ key: routeKey, guides: nextGuides });
      setSelectedIndex(0);
      setOpenStepIndex(0);
      setActiveTab(nextGuides.length > 1 ? 'flows' : 'guide');
      if (nextGuides.length === 0) setIsOpen(false);
    };

    const load = async () => {
      try {
        const response = await fetch(`/api/docs-guide?${query.toString()}`, {
          headers: { accept: 'application/json' },
          signal: controller.signal,
        });
        if (!response.ok) {
          commit([]);
          return;
        }
        const payload: unknown = await response.json();
        const nextGuides =
          typeof payload === 'object' &&
          payload !== null &&
          Array.isArray((payload as { guides?: unknown }).guides)
            ? (payload as { guides: GuidePayload[] }).guides
            : [];
        commit(nextGuides);
      } catch {
        commit([]);
      }
    };

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [pathname, view, routeKey]);

  const applyWidth = useCallback((next: number) => {
    const clamped = clampSidebarWidth(next);
    setWidth(clamped);
    persistWidth(clamped);
  }, []);

  useEffect(() => {
    const onMove = (event: Event) => {
      const drag = dragState.current;
      if (!drag) return;
      const clientX =
        'clientX' in event && typeof event.clientX === 'number' ? event.clientX : drag.startX;
      event.preventDefault();
      applyWidth(drag.startWidth - (clientX - drag.startX));
    };
    const stop = () => {
      dragState.current = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [applyWidth]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen]);

  const closeTutorial = () => setIsOpen(false);

  const openTutorial = () => {
    setIsOpen(true);
    setActiveTab(guides.length > 1 ? 'flows' : 'guide');
    setSelectedIndex(0);
    setOpenStepIndex(0);
  };

  const selectFlow = (index: number) => {
    setSelectedIndex(index);
    setOpenStepIndex(0);
    setActiveTab('guide');
  };

  const toggleStep = (index: number) => {
    setOpenStepIndex((current) => (current === index ? null : index));
  };

  const onResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault();
    dragState.current = { startX: event.clientX, startWidth: width };
    try {
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
    } catch {
      // Capture is optional; the window listeners still receive the drag.
    }
  };

  const onResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      applyWidth(width + KEYBOARD_RESIZE_STEP);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      applyWidth(width - KEYBOARD_RESIZE_STEP);
    }
  };

  if (guides.length === 0) return null;

  const selectedSafe = selectedIndex >= 0 && selectedIndex < guides.length ? selectedIndex : 0;
  const guide = guides[selectedSafe];
  if (!guide) return null;

  const hasTabs = guides.length > 1;
  const showFlows = hasTabs && activeTab === 'flows';
  const asideStyle = {
    '--tutorial-sidebar-width': `${width}px`,
  } as CSSProperties;

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const nextTab: ActiveTab = activeTab === 'flows' ? 'guide' : 'flows';
      setActiveTab(nextTab);
      (nextTab === 'flows' ? flowsTabRef : guideTabRef).current?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab('flows');
      flowsTabRef.current?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab('guide');
      guideTabRef.current?.focus();
    }
  };

  return (
    <>
      <button
        type="button"
        className={styles.fab}
        aria-label="Tutorial"
        aria-expanded={isOpen}
        aria-controls="tutorial-sidebar"
        onClick={isOpen ? closeTutorial : openTutorial}
      >
        <TutorialIcon />
        <span className={styles.fabLabel}>Tutorial</span>
      </button>

      {isOpen ? (
        <aside
          id="tutorial-sidebar"
          className={styles.sidebar}
          aria-label="Tutorial sidebar"
          data-app={app}
          data-width={width}
          style={asideStyle}
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize tutorial sidebar"
            aria-valuemin={TUTORIAL_SIDEBAR_MIN_WIDTH}
            aria-valuemax={TUTORIAL_SIDEBAR_MAX_WIDTH}
            aria-valuenow={width}
            tabIndex={0}
            className={styles.resizeHandle}
            onPointerDown={onResizePointerDown}
            onKeyDown={onResizeKeyDown}
          />
          <div className={styles.header}>
            <span className={styles.headerTitle}>Tutorial</span>
            <button
              type="button"
              className={styles.closeButton}
              aria-label="Close tutorial"
              onClick={closeTutorial}
            >
              <CloseIcon />
            </button>
          </div>

          {hasTabs ? (
            <div role="tablist" aria-label="Tutorial views" className={styles.tabs}>
              <button
                ref={flowsTabRef}
                type="button"
                role="tab"
                id="tutorial-tab-flows"
                aria-selected={activeTab === 'flows'}
                aria-controls="tutorial-panel-flows"
                tabIndex={activeTab === 'flows' ? 0 : -1}
                className={styles.tab}
                onClick={() => setActiveTab('flows')}
                onKeyDown={onTabKeyDown}
              >
                Flows
              </button>
              <button
                ref={guideTabRef}
                type="button"
                role="tab"
                id="tutorial-tab-guide"
                aria-selected={activeTab === 'guide'}
                aria-controls="tutorial-panel-guide"
                tabIndex={activeTab === 'guide' ? 0 : -1}
                className={styles.tab}
                onClick={() => setActiveTab('guide')}
                onKeyDown={onTabKeyDown}
              >
                Guide
              </button>
            </div>
          ) : null}

          <div className={styles.body}>
            {showFlows ? (
              <div
                role="tabpanel"
                id="tutorial-panel-flows"
                aria-labelledby="tutorial-tab-flows"
                className={styles.panel}
              >
                <FlowsPanel guides={guides} onSelect={selectFlow} />
              </div>
            ) : (
              <div
                role={hasTabs ? 'tabpanel' : undefined}
                id={hasTabs ? 'tutorial-panel-guide' : undefined}
                aria-labelledby={hasTabs ? 'tutorial-tab-guide' : undefined}
                className={styles.panel}
              >
                <GuideView
                  key={guide.slug}
                  guide={guide}
                  openStepIndex={openStepIndex}
                  onToggleStep={toggleStep}
                />
              </div>
            )}
          </div>
        </aside>
      ) : null}
    </>
  );
}
