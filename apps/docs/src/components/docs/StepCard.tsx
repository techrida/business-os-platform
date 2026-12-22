import type { StepItem } from '@/lib/docs-schema';
import { AnnotatedShot } from './AnnotatedShot';
import { Callout } from './Callout';
import { UiTarget } from './UiTarget';
import styles from './docs-components.module.css';

export interface StepCardProps {
  step: StepItem;
  index: number;
}

export function StepCard({ step, index }: StepCardProps) {
  return (
    <li className={styles.stepCard}>
      <div className={styles.stepHeader}>
        <span className={styles.stepBadge} aria-hidden="true">
          {index + 1}
        </span>
        <h3 id={`step-${step.id}`} className={styles.stepTitle}>
          {step.title}
        </h3>
      </div>

      <div className={styles.stepBody}>
        <p className={styles.stepSummary}>{step.summary}</p>

        {step.uiTargets.length > 0 ? (
          <div className={styles.stepTargetsRow}>
            <span className={styles.stepTargetsLabel}>Click / use:</span>
            {step.uiTargets.map((target, idx) => (
              <UiTarget key={`${idx}-${target}`} label={target} />
            ))}
          </div>
        ) : null}

        {step.callout ? (
          <Callout tone={step.callout.tone} title={step.callout.title} body={step.callout.body} />
        ) : null}

        {step.shot ? <AnnotatedShot shot={step.shot} /> : null}
      </div>
    </li>
  );
}
