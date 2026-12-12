import styles from '@/components/portal/page.module.css';

export default function Loading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading projects…
      </p>
      <main className={styles.main} aria-busy="true">
        <p className={styles.head}>Loading projects…</p>
        <div className={styles.skeleton} aria-hidden="true" />
      </main>
    </>
  );
}
