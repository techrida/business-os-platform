import type { WorkflowReadinessItem } from '@bos/contracts';
import type { ReactElement } from 'react';

import type { Workflow } from '@/lib/api-admin';

type ReadinessPanelProps = {
  items: readonly WorkflowReadinessItem[] | null;
  workflows: readonly Workflow[];
  people: Readonly<Record<string, string>>;
  groups: Readonly<Record<string, string>>;
};

export function ReadinessPanel(_props: ReadinessPanelProps): ReactElement {
  return <section />;
}
