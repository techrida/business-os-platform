import { describe, expect, it } from 'vitest';

import type { Permission } from '@bos/contracts';

import { visibleProjectTabs } from './tabs';

describe('visible project tabs', () => {
  const allLabels = visibleProjectTabs(() => true).map((tab) => tab.label);

  it('shows every tab to a person with all read grants', () => {
    expect(visibleProjectTabs(() => true).map((tab) => tab.label)).toEqual([
      'Overview',
      'Board',
      'Milestones',
      'Cycles',
      'Budget',
      'Change Requests',
      'UAT',
      'Closure',
      'Billing rates',
    ]);
  });

  const cases: { missing?: Permission; hidden: string[] }[] = [
    { missing: 'project.budget.read', hidden: ['Budget'] },
    { missing: 'change_request.read', hidden: ['Change Requests'] },
    { missing: 'uat.read', hidden: ['UAT'] },
    { missing: 'pm.work_item.read', hidden: ['Board', 'Milestones', 'Cycles'] },
    { missing: 'project.billing_rates.manage', hidden: ['Billing rates'] },
    {
      hidden: [
        'Board',
        'Milestones',
        'Cycles',
        'Budget',
        'Change Requests',
        'UAT',
        'Billing rates',
      ],
    },
  ];

  it.each(cases)('hides tabs when $missing is absent', ({ missing, hidden }) => {
    const tabs = visibleProjectTabs(
      missing === undefined ? () => false : (permission) => permission !== missing,
    );
    expect(tabs.map((tab) => tab.label)).toEqual(
      allLabels.filter((label) => !hidden.includes(label)),
    );
    for (const label of hidden) expect(tabs.some((tab) => tab.label === label)).toBe(false);
    expect(tabs.some((tab) => tab.label === 'Overview')).toBe(true);
    expect(tabs.some((tab) => tab.label === 'Closure')).toBe(true);
  });
});
