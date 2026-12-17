import { describe, expect, it } from 'vitest';

import {
  MAX_CONFLICTS_PER_REQUEST,
  matchConflicts,
  type DueWorkItem,
  type ManagedProject,
} from './leave-conflicts';

const projectId = '00000000-0000-4000-8000-000000000001';
const otherProjectId = '00000000-0000-4000-8000-000000000002';

const items: DueWorkItem[] = [
  {
    userId: 'U1',
    projectId,
    projectName: 'Pump house',
    itemName: 'Commission pump',
    targetDate: '2026-12-10',
  },
  {
    userId: 'U1',
    projectId,
    projectName: 'Pump house',
    itemName: 'Outside the leave',
    targetDate: '2026-12-20',
  },
  {
    userId: 'U2',
    projectId: otherProjectId,
    projectName: 'Other project',
    itemName: 'Another person task',
    targetDate: '2026-12-10',
  },
];

const managedProjects: ManagedProject[] = [
  {
    userId: 'U1',
    projectId,
    projectCode: 'PRJ-1',
    projectName: 'Pump house',
  },
];

describe('leave conflicts', () => {
  it('R1 conflicts are due work items and managed projects', () => {
    expect(
      matchConflicts(
        { key: 'k', userId: 'U1', startDate: '2026-12-09', endDate: '2026-12-11' },
        items,
        managedProjects,
      ),
    ).toEqual([
      {
        kind: 'work_item_due',
        projectId,
        projectName: 'Pump house',
        date: '2026-12-10',
        detail: 'Commission pump is due on 2026-12-10',
      },
      {
        kind: 'project_manager_away',
        projectId,
        projectName: 'Pump house',
        date: null,
        detail: 'Project manager of PRJ-1 Pump house',
      },
    ]);

    expect(
      matchConflicts(
        { key: 'k', userId: null, startDate: '2026-12-09', endDate: '2026-12-11' },
        items,
        managedProjects,
      ),
    ).toEqual([]);

    const capped = matchConflicts(
      { key: 'k', userId: 'U1', startDate: '2026-12-09', endDate: '2026-12-11' },
      Array.from({ length: 25 }, (_, index) => ({
        userId: 'U1',
        projectId,
        projectName: 'Pump house',
        itemName: `Task ${String(index + 1).padStart(2, '0')}`,
        targetDate: '2026-12-10',
      })),
      managedProjects,
    );
    expect(capped).toHaveLength(MAX_CONFLICTS_PER_REQUEST);
  });
});
