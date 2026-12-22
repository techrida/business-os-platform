import styles from './docs-components.module.css';

export interface UiTargetProps {
  /** Exact Business OS button, tab, field, or nav label (supports `CRM -> Leads` or `CRM → Leads`). */
  label: string;
}

export function UiTarget({ label }: UiTargetProps) {
  const parts = label.split(/\s*(?:->|→)\s*/).filter(Boolean);
  if (parts.length === 0) return null;

  return (
    <span className={styles.uiTarget}>
      {parts.map((part, idx) => (
        <span key={`${idx}-${part}`} className={styles.uiTargetPart}>
          {idx > 0 ? (
            <span className={styles.uiTargetArrow} aria-hidden="true">
              →
            </span>
          ) : null}
          <span>{part}</span>
        </span>
      ))}
    </span>
  );
}
