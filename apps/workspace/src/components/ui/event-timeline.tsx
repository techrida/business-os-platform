import type { ReactNode } from 'react';

import type { TimelineTone } from './status-timeline';

export interface TimelineEvent {
  key: string;
  /** ISO instant. Shown in the person's date format. */
  at: string;
  /** Who did it. `null` is shown as `System`. */
  actor: string | null;
  /** What happened, in one line. */
  title: ReactNode;
  /** A second line: a comment, a reason, an amount in words. */
  detail?: ReactNode;
  /** Workspace path of the source record. The title becomes a link. */
  href?: string;
  /** Default `muted`. */
  tone?: TimelineTone;
}

export interface EventTimelineProps {
  /** Names the list for screen readers, for example `History of this invoice`. */
  label: string;
  /** Newest first. */
  events: readonly TimelineEvent[];
  /** Shown when `events` is empty. Default `Nothing recorded yet.` */
  emptyText?: string;
  className?: string;
}

export function EventTimeline(_props: EventTimelineProps): React.JSX.Element {
  throw new Error('not implemented');
}
