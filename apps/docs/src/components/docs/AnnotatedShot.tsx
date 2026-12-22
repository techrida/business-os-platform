'use client';

import { type CSSProperties, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { AnnotationBox, ShotSpec } from '@/lib/docs-schema';
import styles from './docs-components.module.css';

export interface AnnotatedShotProps {
  shot: ShotSpec;
  showLegend?: boolean;
}

function getClampedBox(box: AnnotationBox) {
  const left = Math.min(Math.max(box.xPct, 0), 99);
  const top = Math.min(Math.max(box.yPct, 0), 99);
  const width = Math.min(Math.max(box.wPct, 0.5), 100 - left);
  const height = Math.min(Math.max(box.hPct, 0.5), 100 - top);
  return { left, top, width, height };
}

function getBadgeStyle(left: number, top: number, width: number): CSSProperties {
  const style: CSSProperties = {
    top: top < 6 ? 2 : -12,
  };

  if (top > 96) {
    style.top = 'auto';
    style.bottom = 2;
  }

  if (left < 3) {
    style.left = 2;
    style.right = 'auto';
  } else if (left + width > 97) {
    style.left = 'auto';
    style.right = 2;
  } else {
    style.left = -12;
    style.right = 'auto';
  }

  return style;
}

function ArrowVector({ box, markerId }: { box: AnnotationBox; markerId: string }) {
  if (box.arrow === 'none') return null;

  const cx = box.xPct + box.wPct / 2;
  const cy = box.yPct + box.hPct / 2;

  let x1 = cx;
  let y1 = cy;
  let x2 = cx;
  let y2 = cy;

  if (box.arrow === 'top') {
    x1 = cx;
    y1 = Math.max(2, box.yPct - 7);
    x2 = cx;
    y2 = Math.max(2.5, box.yPct - 0.8);
  } else if (box.arrow === 'bottom') {
    x1 = cx;
    y1 = Math.min(98, box.yPct + box.hPct + 7);
    x2 = cx;
    y2 = Math.min(97.5, box.yPct + box.hPct + 0.8);
  } else if (box.arrow === 'left') {
    x1 = Math.max(2, box.xPct - 7);
    y1 = cy;
    x2 = Math.max(2.5, box.xPct - 0.8);
    y2 = cy;
  } else if (box.arrow === 'right') {
    x1 = Math.min(98, box.xPct + box.wPct + 7);
    y1 = cy;
    x2 = Math.min(97.5, box.xPct + box.wPct + 0.8);
    y2 = cy;
  }

  return (
    <g>
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke="#ffffff"
        strokeWidth="4.5"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
      />
      <line
        x1={x1}
        y1={y1}
        x2={x2}
        y2={y2}
        stroke="#d97706"
        strokeWidth="2.25"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        markerEnd={`url(#${markerId})`}
      />
    </g>
  );
}

function ShotOverlay({
  shot,
  scopeKey,
  showArrows = true,
}: {
  shot: ShotSpec;
  scopeKey: string;
  showArrows?: boolean;
}) {
  const safeId = `${shot.id}-${scopeKey}`.replace(/[^a-zA-Z0-9_-]/g, '');
  const maskId = `bos-spotlight-${safeId}`;
  const markerId = `bos-arrow-${safeId}`;
  const hasSpotlight = shot.spotlightScrim || shot.annotations.some((a) => a.spotlight);
  const spotlightBoxes = shot.spotlightScrim
    ? shot.annotations
    : shot.annotations.filter((a) => a.spotlight);

  return (
    <>
      <svg
        className={styles.shotOverlaySvg}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <marker
            id={markerId}
            markerUnits="userSpaceOnUse"
            markerWidth="1.4"
            markerHeight="1.4"
            viewBox="0 0 6 6"
            refX="4.5"
            refY="3"
            orient="auto"
          >
            <path d="M0,0.5 L5.5,3 L0,5.5 Z" fill="#d97706" />
          </marker>
          {hasSpotlight ? (
            <mask id={maskId}>
              <rect x="0" y="0" width="100" height="100" fill="white" />
              {spotlightBoxes.map((box, index) => {
                const clamped = getClampedBox(box);
                const mx = Math.max(0, clamped.left - 0.5);
                const my = Math.max(0, clamped.top - 0.8);
                return (
                  <rect
                    key={`${box.id}-${index}`}
                    x={mx}
                    y={my}
                    width={Math.min(100 - mx, clamped.width + 1)}
                    height={Math.min(100 - my, clamped.height + 1.6)}
                    rx="1.2"
                    fill="black"
                  />
                );
              })}
            </mask>
          ) : null}
        </defs>

        {hasSpotlight ? (
          <rect
            x="0"
            y="0"
            width="100"
            height="100"
            fill="rgba(15, 23, 42, 0.22)"
            mask={`url(#${maskId})`}
          />
        ) : null}

        {showArrows
          ? shot.annotations.map((box, index) => (
              <ArrowVector key={`arrow-${box.id}-${index}`} box={box} markerId={markerId} />
            ))
          : null}
      </svg>

      <div className={styles.shotBadgeLayer} aria-hidden="true">
        {shot.annotations.map((box, index) => {
          const num = box.stepNumber ?? index + 1;
          const clamped = getClampedBox(box);
          const badgeStyle = getBadgeStyle(clamped.left, clamped.top, clamped.width);
          return (
            <div
              key={`${box.id}-${index}`}
              className={styles.shotRing}
              style={{
                left: `${clamped.left}%`,
                top: `${clamped.top}%`,
                width: `${clamped.width}%`,
                height: `${clamped.height}%`,
              }}
              title={box.label}
            >
              <span className={styles.shotNumBadge} style={badgeStyle}>
                {num}
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function AnnotatedShot({ shot, showLegend = true }: AnnotatedShotProps) {
  const [open, setOpen] = useState(false);
  const [erroredSrc, setErroredSrc] = useState<string | null>(null);
  const imgError = erroredSrc === shot.src;

  return (
    <figure className={styles.shotFigure}>
      {imgError ? (
        <div className={styles.shotErrorCard} role="img" aria-label={shot.alt}>
          <svg
            width="28"
            height="28"
            viewBox="0 0 24 24"
            fill="none"
            className={styles.shotErrorIcon}
            aria-hidden="true"
          >
            <rect
              x="3"
              y="5"
              width="18"
              height="14"
              rx="2"
              stroke="currentColor"
              strokeWidth="1.6"
            />
            <circle cx="8.5" cy="10" r="1.5" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M5 17l4.5-4.5 3.5 3.5 2.5-2.5L19 17"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <strong className={styles.shotErrorTitle}>Screenshot unavailable</strong>
          <span className={styles.shotErrorAlt}>{shot.alt}</span>
        </div>
      ) : (
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger asChild>
            <button
              type="button"
              className={styles.shotButton}
              aria-label={`Zoom screenshot: ${shot.alt}`}
            >
              <div className={styles.shotStage}>
                <img
                  src={shot.src}
                  alt={shot.alt}
                  width={shot.width}
                  height={shot.height}
                  className={styles.shotImg}
                  loading="lazy"
                  onError={() => setErroredSrc(shot.src)}
                />
                <ShotOverlay shot={shot} scopeKey="inline" />
              </div>
              <span className={styles.shotZoomHint} aria-hidden="true">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                  <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.6" />
                  <path
                    d="M10.5 10.5L14 14M7 5v4M5 7h4"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                Zoom
              </span>
            </button>
          </Dialog.Trigger>

          <Dialog.Portal>
            <Dialog.Overlay className={styles.lightboxOverlay} />
            <Dialog.Content className={styles.lightboxContent}>
              <div className={styles.lightboxHeader}>
                <Dialog.Title className={styles.lightboxTitle}>
                  {shot.caption ?? shot.alt}
                </Dialog.Title>
                <Dialog.Close asChild>
                  <button type="button" className={styles.lightboxClose} aria-label="Close preview">
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M4 4l8 8M12 4l-8 8"
                        stroke="currentColor"
                        strokeWidth="1.75"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                </Dialog.Close>
              </div>

              <div className={styles.lightboxBody}>
                <div className={styles.lightboxFrame}>
                  <img
                    src={shot.src}
                    alt={shot.alt}
                    width={shot.width}
                    height={shot.height}
                    className={styles.lightboxImg}
                    onError={() => setErroredSrc(shot.src)}
                  />
                  <ShotOverlay shot={shot} scopeKey="lightbox" />
                </div>
              </div>

              <div className={styles.lightboxFooter}>
                <Dialog.Description>
                  {shot.caption ?? shot.alt}
                  {shot.annotations.length > 0 ? ' — Press Escape to close.' : ''}
                </Dialog.Description>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}

      {shot.caption ? <figcaption className={styles.shotCaption}>{shot.caption}</figcaption> : null}

      {showLegend && shot.annotations.length > 0 ? (
        <ul className={styles.shotLegend} aria-label="Screenshot callouts">
          {shot.annotations.map((box, index) => (
            <li key={`legend-${box.id}-${index}`} className={styles.shotLegendItem}>
              <span className={styles.shotLegendNum}>{box.stepNumber ?? index + 1}</span>
              <span className={styles.shotLegendLabel}>{box.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
