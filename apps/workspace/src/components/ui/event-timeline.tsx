// A record's events as a vertical list, newest first (plan ruling 12). Shared across lanes: the props are a
// cross-lane contract (names/platform/ui.md), so they change only through the ledger.
import { formatKathmandu } from '@bos/locale';
import Link from 'next/link';
import type { ReactNode } from 'react';

import styles from './event-timeline.module.css';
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

function when(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? at : formatKathmandu(date, 'datetime');
}

export function EventTimeline({
  label,
  events,
  emptyText,
  className,
}: EventTimelineProps): React.JSX.Element {
  if (events.length === 0) {
    return (
      <p className={[styles.empty, className].filter(Boolean).join(' ')}>
        {emptyText ?? 'Nothing recorded yet.'}
      </p>
    );
  }
  return (
    <ol className={[styles.list, className].filter(Boolean).join(' ')} aria-label={label}>
      {events.map((event) => (
        <li key={event.key} className={`${styles.event} ${styles[event.tone ?? 'muted']}`}>
          <span className={styles.dot} aria-hidden="true" />
          <span className={styles.title}>
            {event.href ? <Link href={event.href}>{event.title}</Link> : event.title}
          </span>
          <span className={styles.meta}>
            <time dateTime={event.at}>{when(event.at)}</time> · {event.actor ?? 'System'}
          </span>
          {event.detail === undefined ? null : (
            <span className={styles.detail}>{event.detail}</span>
          )}
        </li>
      ))}
    </ol>
  );
}
