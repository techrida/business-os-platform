import styles from '@/components/portal/page.module.css';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

export default function ProjectNotFound() {
  return (
    <main className={styles.main}>
      <h1 className={styles.title}>Project not found</h1>
      <EmptyState
        title="We could not find that project"
        icon="briefcase"
        action={<LinkButton href="/projects">Your projects</LinkButton>}
      >
        Open your project list to see projects shared with your company.
      </EmptyState>
    </main>
  );
}
