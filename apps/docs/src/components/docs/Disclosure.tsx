import type { ReactNode } from 'react';
import styles from './docs-components.module.css';

export interface DisclosureProps {
  question: string;
  answer?: string;
  defaultOpen?: boolean;
  children?: ReactNode;
}

export function Disclosure({ question, answer, defaultOpen = false, children }: DisclosureProps) {
  const hasContent = Boolean(children) || Boolean(answer?.trim());
  if (!question.trim() || !hasContent) return null;

  return (
    <details className={styles.disclosure} open={defaultOpen}>
      <summary className={styles.disclosureSummary}>
        <span className={styles.disclosureQuestion}>{question}</span>
        <svg
          className={styles.disclosureChevron}
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M4 6l4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </summary>
      <div className={styles.disclosureBody}>{children ?? answer}</div>
    </details>
  );
}
