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

  it('lists each stopping step with the workflow name and the step target', () => {
    const html = renderToStaticMarkup(
      <ReadinessPanel
        items={[
          {
            documentType: wf.documentType,
            stepId: 'fin',
            reason:
              'Only one person can approve this step today, so a request they raise themselves stops here.',
          },
          {
            documentType: 'unknown_type',
            stepId: 'x',
            reason: 'No one can approve this step today.',
          },
        ]}
        workflows={[wf]}
        people={{}}
        groups={{}}
      />,
    );

    expect(html).toContain('Some approvals would stop today');
    expect(html).toContain('<strong>Small ready</strong>');
    expect(html).toContain('Role: ');
    expect(html).toContain(
      'Only one person can approve this step today, so a request they raise themselves stops here.',
    );
    expect(html).toContain('a step');
    expect(html).toContain(
      'To fix a step, give the role or group another person, add a delegate under Delegations, or give the step fallback roles in a new draft.',
    );
  });

  it('says the check could not run', () => {
    const html = renderToStaticMarkup(
      <ReadinessPanel items={null} workflows={[wf]} people={{}} groups={{}} />,
    );

    expect(html).toContain('Could not check who can approve today. Reload the page to try again.');
  });
});
