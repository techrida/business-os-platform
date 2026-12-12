import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SpecSummary } from './spec-summary';
const id = '11111111-1111-4111-8111-111111111111';
const spec = {
  documentType: 'test_memo',
  steps: [{ id: 'review', kind: 'user', user: id, reason: 'Review' }],
  rules: [],
};
it('names approvers in published workflow summaries and uses an unavailable state when missing', () => {
  const named = renderToStaticMarkup(<SpecSummary spec={spec} people={{ [id]: 'Mina' }} />);
  expect(named).toContain('Person: Mina');
  expect(named).not.toContain(id);
  const missing = renderToStaticMarkup(<SpecSummary spec={spec} />);
  expect(missing).toContain('Name unavailable');
  expect(missing).not.toContain(id);
});
it('names roles in plain words', () => {
  const html = renderToStaticMarkup(
    <SpecSummary
      spec={{
        documentType: 'test_memo',
        steps: [
          { id: 'a', kind: 'role', role: 'operations_head', reason: 'Ops' },
          {
            id: 'h',
            kind: 'department_head',
            fallbackRoles: ['pmo', 'management'],
            reason: 'Head',
          },
        ],
        rules: [],
        sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
      }}
    />,
  );
  expect(html).toContain('Role: Operations Head');
  expect(html).toContain('falls back to PMO, then Management');
  expect(html).toContain('escalation to Founder');
  expect(html).not.toContain('operations_head');
});
