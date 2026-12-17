import styles from './page.module.css';

export function PageLoading({ title }: { title: string }) {
  return (
    <>
      <p className="sr-only" role="status">
        Loading…
      </p>
      <main className={styles.main} aria-busy="true">
        <div className={styles.head}>
          <h1 className={styles.title}>{title}</h1>
          <p className={styles.lede}>Loading…</p>
        </div>
        <div className={styles.skeleton} aria-hidden="true" />
      </main>
    </>
  );
}
