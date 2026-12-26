import type { ReactNode } from 'react';
import styles from './mcp.module.css';

export type StateTone = 'brand' | 'success' | 'error' | 'neutral';

const TONE_CLASS: Record<StateTone, string> = {
  brand: styles.toneBrand ?? '',
  success: styles.toneSuccess ?? '',
  error: styles.toneError ?? '',
  neutral: styles.toneNeutral ?? '',
};

export interface StateCardProps {
  tone: StateTone;
  icon: ReactNode;
  title: string;
  description: ReactNode;
  children?: ReactNode;
}

export function StateCard({ tone, icon, title, description, children }: StateCardProps) {
  return (
    <section className={`${styles.stateCard} ${TONE_CLASS[tone]}`} aria-live="polite">
      <div className={styles.stateIcon} aria-hidden="true">
        {icon}
      </div>
      <h1 className={styles.stateTitle}>{title}</h1>
      <div className={styles.stateText}>{description}</div>
      {children}
    </section>
  );
}
