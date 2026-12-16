import styles from './check-in.module.css';

export interface ConsentPanelProps {
  text: string;
  version: number;
}

export function ConsentPanel({ text, version }: ConsentPanelProps): React.JSX.Element {
  return (
    <section aria-labelledby="checkin-terms">
      <h2 id="checkin-terms">Check-in terms</h2>
      <div className={styles.consentText}>{text}</div>
      <p className={styles.muted}>Version {version}</p>
    </section>
  );
}
