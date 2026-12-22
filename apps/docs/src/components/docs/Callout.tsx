import styles from './docs-components.module.css';

export type CalloutTone = 'info' | 'warning' | 'success' | 'error';

export interface CalloutProps {
  tone: CalloutTone;
  title?: string | undefined;
  body: string;
}

const TONE_CLASS: Record<CalloutTone, string> = {
  info: styles.calloutInfo ?? '',
  warning: styles.calloutWarning ?? '',
  success: styles.calloutSuccess ?? '',
  error: styles.calloutError ?? '',
};

function ToneIcon({ tone }: { tone: CalloutTone }) {
  if (tone === 'success') {
    return (
      <svg className={styles.calloutIcon} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" />
        <path
          d="M6.5 10.2l2.3 2.3 4.7-5"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (tone === 'warning') {
    return (
      <svg className={styles.calloutIcon} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M10 3L2.5 16.5h15L10 3z"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
        <path
          d="M10 8v4m0 2.5h.01"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (tone === 'error') {
    return (
      <svg className={styles.calloutIcon} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" />
        <path
          d="M7.5 7.5l5 5m0-5l-5 5"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg className={styles.calloutIcon} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M10 9.2v4.3m0-7h.01"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Callout({ tone, title, body }: CalloutProps) {
  return (
    <div
      className={`${styles.callout} ${TONE_CLASS[tone]}`}
      role={tone === 'error' ? 'alert' : 'note'}
    >
      <ToneIcon tone={tone} />
      <div className={styles.calloutContent}>
        {title ? <div className={styles.calloutTitle}>{title}</div> : null}
        <div className={styles.calloutBody}>{body}</div>
      </div>
    </div>
  );
}
