import styles from '@/components/portal/page.module.css';

export default function Loading() {
  return (
    <main className={styles.main} aria-busy="true">
      <p className={styles.head} role="status">
        Loading projects…
      </p>
      <div className={styles.skeleton} aria-hidden="true" />
    </main>
  );
}
