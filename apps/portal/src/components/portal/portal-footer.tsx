import styles from './portal-footer.module.css';

export function PortalFooter() {
  return (
    <footer className={styles.footer}>
      <a
        href="https://github.com/techrida/business-os-platform"
        target="_blank"
        rel="noopener noreferrer"
      >
        Source code (AGPL-3.0)
      </a>
    </footer>
  );
}
