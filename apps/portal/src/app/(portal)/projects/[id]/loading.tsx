import styles from '@/components/portal/page.module.css';

export default function Loading() {
  return (
    <>
      <p className="sr-only" role="status">
        Loading project details…
      </p>
      <main className={styles.main} aria-busy="true">
        <p className={styles.head}>Loading project details…</p>
        <div className={styles.skeleton} aria-hidden="true" />
      </main>
    </>
  );
}
