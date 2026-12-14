import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Workflow } from '@/lib/api-admin';

import { ReadinessPanel } from './readiness-panel';

const wf: Workflow = {
  id: 'workflow-1',
  key: 'small_ready',
  name: 'Small ready',
  documentType: 'small_ready',
  currentVersionId: 'version-1',
  versions: [
    {
      id: 'version-1',
      version: 1,
      status: 'published',
      spec: {
        documentType: 'small_ready',
        steps: [{ id: 'fin', kind: 'role', role: 'finance', reason: 'Finance signs' }],
      },
      publishedAt: '2026-12-01T00:00:00.000Z',
    },
  ],
};

describe('ReadinessPanel', () => {
  it('says nothing would stop when the list is empty', () => {
    const html = renderToStaticMarkup(
      <ReadinessPanel items={[]} workflows={[wf]} people={{}} groups={{}} />,
    );

    expect(html).toContain('Who can approve today');
    expect(html).toContain('Every workflow in use has someone to approve each step today.');
  });
});
