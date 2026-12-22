'use client';

import { useEffect, useRef, useState } from 'react';
import type { StepItem, WorkflowDemoSpec } from '@/lib/docs-schema';
import styles from './docs-components.module.css';

export interface WorkflowDemoProps {
  demo: WorkflowDemoSpec;
  steps?: StepItem[];
  skipHref?: string;
}

export function WorkflowDemo({ demo, steps = [], skipHref = '#steps' }: WorkflowDemoProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const failedSourcesRef = useRef<Set<string>>(new Set());
  const sourceUrls = [demo.webmSrc, demo.mp4Src].filter((src): src is string => Boolean(src));
  const hasConfiguredVideo = sourceUrls.length > 0;
  const safeDuration = Math.max(1, Number.isFinite(demo.durationSec) ? demo.durationSec : 1);

  const [videoFailed, setVideoFailed] = useState(false);
  const [erroredStoryboardSrc, setErroredStoryboardSrc] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [needsManualPlay, setNeedsManualPlay] = useState(true);
  const [playbackRate, setPlaybackRate] = useState<0.75 | 1>(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [activeChapterIdx, setActiveChapterIdx] = useState(0);

  const hasVideo = hasConfiguredVideo && !videoFailed;

  // Reset error tracking if video source URLs change
  useEffect(() => {
    failedSourcesRef.current.clear();
    setVideoFailed(false);
    setHasEnded(false);
    setIsPlaying(false);
    setCurrentTime(0);
  }, [demo.webmSrc, demo.mp4Src]);

  // Storyboard mode when no video file is attached yet or video failed to load
  const storyboardFrames = steps.filter((s) => Boolean(s.shot?.src));
  const chapters =
    demo.chapters.length > 0
      ? demo.chapters
      : steps.map((s, idx) => ({
          step: idx + 1,
          label: s.title,
          startSec: Math.round((safeDuration / Math.max(steps.length, 1)) * idx),
        }));

  // Respect desktop autoplay-once rule vs mobile (<768px) & prefers-reduced-motion click-to-play
  useEffect(() => {
    if (!hasVideo || typeof window.matchMedia !== 'function') return;
    const isDesktop = window.matchMedia('(min-width: 768px)').matches;
    const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const shouldAutoplay = isDesktop && !prefersReduced;
    setNeedsManualPlay(!shouldAutoplay);

    if (shouldAutoplay && videoRef.current) {
      const video = videoRef.current;
      video.muted = true;
      video.play().then(
        () => setIsPlaying(true),
        () => setNeedsManualPlay(true),
      );
    }
  }, [hasVideo]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Auto-advance storyboard preview when user presses Play in storyboard mode
  useEffect(() => {
    if (hasVideo || !isPlaying || chapters.length <= 1) return;
    const stepMs = Math.max(
      1800,
      Math.round((safeDuration * 1000) / chapters.length / playbackRate),
    );
    const timer = window.setInterval(() => {
      setActiveChapterIdx((prev) => {
        if (prev + 1 >= chapters.length) {
          setIsPlaying(false);
          setHasEnded(true);
          return prev;
        }
        return prev + 1;
      });
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [hasVideo, isPlaying, chapters.length, safeDuration, playbackRate]);

  function handleSourceError(src: string) {
    failedSourcesRef.current.add(src);
    if (failedSourcesRef.current.size >= sourceUrls.length) {
      setVideoFailed(true);
      setIsPlaying(false);
      setNeedsManualPlay(true);
    }
  }

  function handleVideoError() {
    setVideoFailed(true);
    setIsPlaying(false);
    setNeedsManualPlay(true);
  }

  function handlePlayPause() {
    if (hasVideo && videoRef.current) {
      const video = videoRef.current;
      if (hasEnded) {
        video.currentTime = 0;
        setHasEnded(false);
      }
      if (video.paused) {
        video.muted = true;
        video.play().then(
          () => {
            setIsPlaying(true);
            setNeedsManualPlay(false);
          },
          () => setNeedsManualPlay(true),
        );
      } else {
        video.pause();
        setIsPlaying(false);
      }
      return;
    }

    if (hasEnded) {
      setActiveChapterIdx(0);
      setHasEnded(false);
      setIsPlaying(true);
      return;
    }
    setIsPlaying((prev) => !prev);
  }

  function handleReplay() {
    if (hasVideo && videoRef.current) {
      const video = videoRef.current;
      video.currentTime = 0;
      video.muted = true;
      setHasEnded(false);
      setCurrentTime(0);
      setActiveChapterIdx(0);
      video.play().then(
        () => {
          setIsPlaying(true);
          setNeedsManualPlay(false);
        },
        () => setNeedsManualPlay(true),
      );
      return;
    }
    setActiveChapterIdx(0);
    setHasEnded(false);
    setIsPlaying(true);
  }

  function handleJumpToChapter(idx: number, startSec: number) {
    setActiveChapterIdx(idx);
    setHasEnded(false);
    if (hasVideo && videoRef.current) {
      videoRef.current.currentTime = startSec;
      setCurrentTime(startSec);
    }
  }

  function toggleSpeed() {
    setPlaybackRate((prev) => (prev === 1 ? 0.75 : 1));
  }

  function handleTimeUpdate() {
    const video = videoRef.current;
    if (!video) return;
    const t = video.currentTime;
    setCurrentTime(t);
    let nextIdx = 0;
    for (let i = 0; i < chapters.length; i += 1) {
      if ((chapters[i]?.startSec ?? 0) <= t + 0.15) {
        nextIdx = i;
      }
    }
    setActiveChapterIdx(nextIdx);
  }

  const activeChapter = chapters[activeChapterIdx];
  const matchedStep = activeChapter ? steps[activeChapter.step - 1] : steps[0];
  const activeStoryboardSrc =
    matchedStep?.shot?.src ??
    storyboardFrames[activeChapterIdx % Math.max(1, storyboardFrames.length)]?.shot?.src ??
    demo.posterSrc;
  const storyboardBroken = !activeStoryboardSrc || erroredStoryboardSrc === activeStoryboardSrc;
  const showRestartButton = !hasEnded && (isPlaying || currentTime > 0 || activeChapterIdx > 0);
  const canPlayStoryboard = !storyboardBroken || chapters.length > 1;
  const progressPct = hasVideo
    ? Math.min(100, (currentTime / safeDuration) * 100)
    : chapters.length > 0
      ? Math.min(100, ((activeChapterIdx + 1) / chapters.length) * 100)
      : 0;

  return (
    <section
      id="quick-watch-preview"
      aria-label="Quick-watch workflow preview"
      style={{ scrollMarginTop: 88 }}
    >
      <div className={styles.demoCard}>
        <div className={styles.demoTopBar}>
          <span className={styles.demoLabel}>
            {hasVideo
              ? 'Quick-watch preview'
              : videoFailed
                ? 'Step preview (video unavailable)'
                : 'Interactive storyboard preview'}
            <span className={styles.demoDuration}>· {safeDuration}s · Muted</span>
          </span>
          <a href={skipHref} className={styles.demoSkip}>
            Skip preview — jump to steps ↓
          </a>
        </div>

        <div className={styles.demoViewport}>
          {hasVideo ? (
            <>
              <video
                ref={videoRef}
                className={styles.demoVideo}
                poster={demo.posterSrc}
                aria-label={demo.caption ?? 'Workflow walkthrough preview (silent video)'}
                muted
                playsInline
                preload="metadata"
                onPlay={() => {
                  setIsPlaying(true);
                  setNeedsManualPlay(false);
                }}
                onPause={() => setIsPlaying(false)}
                onEnded={() => {
                  setIsPlaying(false);
                  setHasEnded(true);
                  setCurrentTime(safeDuration);
                }}
                onError={handleVideoError}
                onTimeUpdate={handleTimeUpdate}
              >
                {demo.webmSrc ? (
                  <source
                    src={demo.webmSrc}
                    type="video/webm"
                    onError={() => handleSourceError(demo.webmSrc ?? '')}
                  />
                ) : null}
                {demo.mp4Src ? (
                  <source
                    src={demo.mp4Src}
                    type="video/mp4"
                    onError={() => handleSourceError(demo.mp4Src ?? '')}
                  />
                ) : null}
              </video>

              {needsManualPlay && !isPlaying ? (
                <div className={styles.demoPosterOverlay}>
                  <button type="button" className={styles.demoPlayButton} onClick={handlePlayPause}>
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 16 16"
                      fill="currentColor"
                      aria-hidden="true"
                    >
                      <path d="M4 2.5l9 5.5-9 5.5V2.5z" />
                    </svg>
                    Play preview ({safeDuration}s)
                  </button>
                </div>
              ) : null}
            </>
          ) : !storyboardBroken && activeStoryboardSrc ? (
            <>
              <img
                src={activeStoryboardSrc}
                alt={matchedStep?.shot?.alt ?? activeChapter?.label ?? 'Workflow preview frame'}
                className={styles.demoVideo}
                onError={() => setErroredStoryboardSrc(activeStoryboardSrc)}
              />
              <span className={styles.demoStoryboardBadge}>
                {videoFailed
                  ? `Video unavailable · Step ${activeChapter?.step ?? 1} of ${Math.max(chapters.length, 1)}`
                  : `Step ${activeChapter?.step ?? 1} of ${Math.max(chapters.length, 1)}`}
              </span>
              {activeChapter ? (
                <div className={styles.demoStoryboardCaptionBar}>
                  <span className={styles.demoStoryboardCaptionText}>{activeChapter.label}</span>
                  <span className={styles.demoStoryboardCaptionStatus}>
                    {isPlaying ? 'Playing storyboard…' : hasEnded ? 'Finished' : 'Static preview'}
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            <div className={styles.demoPlaceholder} role="status">
              <strong>
                {videoFailed ? 'Preview video could not be loaded' : 'Interactive step walkthrough'}
              </strong>
              <span>Use the chapter pills below or scroll straight to the numbered steps.</span>
            </div>
          )}
        </div>

        <div className={styles.demoProgressTrack} aria-hidden="true">
          <div className={styles.demoProgressFill} style={{ width: `${progressPct}%` }} />
        </div>

        <div className={styles.demoControls}>
          <div className={styles.demoTransport}>
            {hasVideo || canPlayStoryboard ? (
              <button type="button" className={styles.demoControlBtn} onClick={handlePlayPause}>
                {isPlaying ? 'Pause' : hasEnded ? 'Replay' : 'Play'}
              </button>
            ) : null}
            {showRestartButton ? (
              <button type="button" className={styles.demoControlBtn} onClick={handleReplay}>
                Restart
              </button>
            ) : null}
            {hasVideo || canPlayStoryboard ? (
              <button
                type="button"
                className={styles.demoControlBtn}
                onClick={toggleSpeed}
                aria-label={`Playback speed ${playbackRate}x. Click to toggle.`}
              >
                {playbackRate === 1 ? '1×' : '0.75×'}
              </button>
            ) : null}
          </div>

          {chapters.length > 0 ? (
            <div className={styles.demoChapters} role="group" aria-label="Jump to step">
              {chapters.map((chapter, idx) => (
                <button
                  key={`${chapter.step}-${idx}-${chapter.label}`}
                  type="button"
                  className={`${styles.demoChapterPill} ${
                    idx === activeChapterIdx ? styles.demoChapterPillActive : ''
                  }`}
                  onClick={() => handleJumpToChapter(idx, chapter.startSec)}
                  aria-pressed={idx === activeChapterIdx}
                >
                  {chapter.step}. {chapter.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {demo.caption ? <p className={styles.demoCaption}>{demo.caption}</p> : null}
    </section>
  );
}
