import type { SetupStatusDto } from '@bos/contracts';
import Link from 'next/link';

import { Icon } from '@/components/ui/icon';
import { Panel } from '@/components/ui/panel';
import { getSetupStatus } from '@/lib/api-setup';

import styles from './finish-setup-card.module.css';
import type { OverviewCardProps } from './types';

export async function FinishSetupCard({
  session,
}: OverviewCardProps): Promise<React.JSX.Element | null> {
  let status: SetupStatusDto;
  try {
    status = await getSetupStatus(session);
  } catch {
    return null;
  }
  if (status.done) return null;
  const doneCount = status.steps.filter((s) => s.done).length;
  return (
    <Panel
      title="Finish setting up"
      description={`${doneCount} of ${status.steps.length} steps done. Each step opens the page where you set it up.`}
    >
      <ol className={styles.steps} aria-label="Setup steps">
        {status.steps.map((step) => (
          <li key={step.key} className={styles.step}>
            <Link href={step.href}>{step.label}</Link>
            {step.done ? (
              <span className={styles.done}>
                <Icon name="check-circle" size={16} />
                Done
              </span>
            ) : (
              <span className={styles.todo}>To do</span>
            )}
          </li>
        ))}
      </ol>
    </Panel>
  );
}
