export type TutorialApp = 'workspace' | 'portal';

export type TutorialCalloutTone = 'info' | 'warning' | 'success' | 'error';

export type TutorialArrow = 'none' | 'top' | 'right' | 'bottom' | 'left';

export interface TutorialAnnotation {
  id: string;
  stepNumber?: number | undefined;
  label: string;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  arrow?: TutorialArrow | undefined;
  spotlight?: boolean | undefined;
}

export interface TutorialShot {
  id: string;
  src: string;
  alt: string;
  caption?: string | undefined;
  width?: number | undefined;
  height?: number | undefined;
  spotlightScrim?: boolean | undefined;
  annotations?: TutorialAnnotation[] | undefined;
}

export interface TutorialDemoChapter {
  step: number;
  label: string;
  startSec: number;
}

export interface TutorialDemo {
  webmSrc?: string | undefined;
  mp4Src?: string | undefined;
  posterSrc?: string | undefined;
  durationSec?: number | undefined;
  caption?: string | undefined;
  chapters?: TutorialDemoChapter[] | undefined;
}

export interface TutorialCallout {
  tone: TutorialCalloutTone;
  title?: string | undefined;
  body: string;
}

export interface TutorialStep {
  id: string;
  title: string;
  summary: string;
  uiTargets?: string[] | undefined;
  callout?: TutorialCallout | undefined;
  shot?: TutorialShot | undefined;
}

export interface TutorialBlockedIssue {
  question: string;
  answer: string;
}

export interface GuidePayload {
  slug: string;
  title: string;
  shortTitle?: string | undefined;
  description: string;
  type: string;
  app: string;
  estimatedMinutes?: number | undefined;
  roles?: string[] | undefined;
  permissions?: string[] | undefined;
  appRoute?: string | undefined;
  demo?: TutorialDemo | undefined;
  steps?: TutorialStep[] | undefined;
  blockedIssues?: TutorialBlockedIssue[] | undefined;
  docsUrl?: string | undefined;
}

export interface DocsGuideResponse {
  guides?: GuidePayload[] | undefined;
}
