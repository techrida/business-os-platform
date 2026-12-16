import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

import styles from './sign.module.css';

export default function ContractSignNotFound() {
  return (
    <main className={styles.page}>
      <h1>Contract not found.</h1>
      <EmptyState
        title="We could not find that contract"
        icon="file-text"
        action={<LinkButton href="/">Back to home</LinkButton>}
      >
        Check the link you followed, or return to the portal home page.
      </EmptyState>
    </main>
  );
}
