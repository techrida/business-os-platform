import styles from '@/components/portal/page.module.css';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

export default function ContractNotFound() {
  return (
    <main className={styles.main}>
      <div className={styles.head}>
        <h1 className={styles.title}>Contract not found</h1>
      </div>
      <EmptyState
        title="We could not find that contract"
        icon="file-text"
        action={<LinkButton href="/contracts">Your contracts</LinkButton>}
      >
        Check the link you followed, or open your contracts to find it.
      </EmptyState>
    </main>
  );
}
