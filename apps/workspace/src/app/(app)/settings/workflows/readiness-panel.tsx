import { type StepSpec, WorkflowSpecSchema, type WorkflowReadinessItem } from '@bos/contracts';
import type { ReactElement } from 'react';

import { Alert } from '@/components/ui/alert';
import type { Workflow } from '@/lib/api-admin';

import { workflowTypeLabel } from './labels';
import { describeStepTarget } from './spec-form';
import styles from './workflows.module.css';

type ReadinessPanelProps = {
  items: readonly WorkflowReadinessItem[] | null;
  workflows: readonly Workflow[];
  people: Readonly<Record<string, string>>;
  groups: Readonly<Record<string, string>>;
};

function stepOf(workflow: Workflow, stepId: string): StepSpec | undefined {
  const version = workflow.versions.find((item) => item.id === workflow.currentVersionId);
  if (version === undefined) return undefined;
  const parsed = WorkflowSpecSchema.safeParse(version.spec);
  if (!parsed.success) return undefined;
  return [...parsed.data.steps, ...parsed.data.rules.map((rule) => rule.add)].find(
    (step) => step.id === stepId,
  );
}

function line(
  item: WorkflowReadinessItem,
  workflows: readonly Workflow[],
  people: Readonly<Record<string, string>>,
  groups: Readonly<Record<string, string>>,
): { name: string; target: string } {
  const workflow = workflows.find((entry) => entry.documentType === item.documentType);
  const name = workflow?.name ?? workflowTypeLabel(item.documentType);
  const step = workflow === undefined ? undefined : stepOf(workflow, item.stepId);
  const target =
    step === undefined ? 'a step' : describeStepTarget(step, { ...people }, { ...groups });
  return { name, target };
}

export function ReadinessPanel({
  items,
  workflows,
  people,
  groups,
}: ReadinessPanelProps): ReactElement {
  return (
    <section className={styles.readiness} aria-labelledby="wf-readiness">
      <h3 id="wf-readiness" className={styles.specHeading}>
        Who can approve today
      </h3>
      {items === null ? (
        <Alert tone="error">
          Could not check who can approve today. Reload the page to try again.
        </Alert>
      ) : items.length === 0 ? (
        <p className={styles.hint}>Every workflow in use has someone to approve each step today.</p>
      ) : (
        <Alert tone="warning" title="Some approvals would stop today">
          <ul>
            {items.map((item) => {
              const { name, target } = line(item, workflows, people, groups);
              return (
                <li key={`${item.documentType}:${item.stepId}`}>
                  <strong>{name}</strong> - {target}: {item.reason}
                </li>
              );
            })}
          </ul>
          <p>
            To fix a step, give the role or group another person, add a delegate under Delegations,
            or give the step fallback roles in a new draft.
          </p>
        </Alert>
      )}
    </section>
  );
}
