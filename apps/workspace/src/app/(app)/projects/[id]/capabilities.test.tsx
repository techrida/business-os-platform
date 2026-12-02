// The upload controls of the board, milestones and cycles pages come from the grants the API checks: a work-item file
// needs `documents.upload` (POST /v1/documents), and a customer-shared project file also needs the
// `project.milestone.write` owner rule (pm-document-owner.policies.ts).
import { type AccessScope, DEFAULT_ROLE_PERMISSIONS, type Permission } from '@bos/contracts';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PmCapabilities } from '@/components/pm/pm-types';

const mocks = vi.hoisted(() => ({ getGrants: vi.fn(), me: { id: '' } }));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/grants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/grants')>()),
  getGrants: mocks.getGrants,
}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: () => Promise.resolve({ accessToken: 'test' }),
}));
vi.mock('@/lib/live-permissions', () => ({
  getMeOrNull: () => Promise.resolve({ id: mocks.me.id, displayName: 'Staff' }),
}));
vi.mock('@/lib/business-labels', () => ({ userNames: () => Promise.resolve(new Map()) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('@/components/pm/pm-milestones-view', () => ({ PmMilestonesView: () => null }));
vi.mock('@/components/pm/pm-cycles-view', () => ({ PmCyclesView: () => null }));
vi.mock('@/components/pm/pm-board-client', () => ({ PmBoardClient: () => null }));

const PROJECT_ID = '00000000-0000-4000-8000-000000000001';
const PM = '00000000-0000-4000-8000-000000000002';
const MEMBER = '00000000-0000-4000-8000-000000000003';
const OUTSIDER = '00000000-0000-4000-8000-000000000004';

vi.mock('@/lib/api-pm', () => {
  const team = [{ userId: '00000000-0000-4000-8000-000000000003', displayName: 'Member' }];
  const project = {
    id: '00000000-0000-4000-8000-000000000001',
    status: 'active',
    salesOrderId: null,
    projectManagerUserId: '00000000-0000-4000-8000-000000000002',
    team,
  };
  const empty = () => Promise.resolve({ items: [] });
  return {
    getPmProject: () => Promise.resolve(project),
    resolveProjectTeam: () => Promise.resolve(team),
    getProjectBillingSchedule: () => Promise.resolve(null),
    hydrateSharedDocuments: () => Promise.resolve([]),
    listMilestones: empty,
    listPortalComments: empty,
    listSharedDocuments: empty,
    listWorkItems: () => Promise.resolve([]),
    listPmCycles: () => Promise.resolve([]),
    listPmStates: () => Promise.resolve([]),
    listPmLabels: () => Promise.resolve([]),
    listPmViews: () => Promise.resolve([]),
  };
});

const { default: MilestonesPage } = await import('./milestones/page');
const { default: CyclesPage } = await import('./cycles/page');
const { default: BoardPage } = await import('./board/page');

type Page = 'board' | 'milestones' | 'cycles';

async function capabilitiesOn(
  page: Page,
  who: string,
  grants: [Permission, AccessScope][],
): Promise<PmCapabilities> {
  mocks.me.id = who;
  mocks.getGrants.mockResolvedValue(new Map(grants));
  const params = Promise.resolve({ id: PROJECT_ID });
  const element = (
    page === 'board'
      ? await BoardPage({ params, searchParams: Promise.resolve({}) })
      : page === 'milestones'
        ? await MilestonesPage({ params })
        : await CyclesPage({ params })
  ) as ReactElement<{
    capabilities?: PmCapabilities;
    initialData?: { capabilities: PmCapabilities };
  }>;
  const capabilities = element.props.capabilities ?? element.props.initialData?.capabilities;
  if (!capabilities) throw new Error(`${page} rendered no capabilities`);
  return capabilities;
}

beforeEach(() => {
  mocks.getGrants.mockReset();
});

describe('project page upload controls', () => {
  it('shows no upload control to a custom role with milestone write but no documents.upload', async () => {
    const grants: [Permission, AccessScope][] = [
      ['project.read', 'all'],
      ['project.milestone.write', 'all'],
    ];
    for (const page of ['milestones', 'cycles'] as const) {
      const caps = await capabilitiesOn(page, PM, grants);
      expect(caps.workItemUploads, page).toBe('none');
      expect(caps.canShareDocuments, page).toBe(false);
    }
  });

  it('gives a team member with documents.upload but no milestone write the work-item upload capability on the cycles page', async () => {
    const caps = await capabilitiesOn('cycles', MEMBER, [
      ['project.read', 'own'],
      ['documents.upload', 'own'],
      ['pm.work_item.progress', 'own'],
    ]);
    expect(caps.workItemUploads).toBe('own_items');
    expect(caps.canShareDocuments).toBe(false);
  });

  it('lets only the PM (or an all-scope milestone writer) share project files with the customer', async () => {
    const own: [Permission, AccessScope][] = [
      ['documents.upload', 'own'],
      ['pm.work_item.progress', 'own'],
      ['project.milestone.write', 'own'],
    ];
    expect(await capabilitiesOn('milestones', PM, own)).toMatchObject({
      workItemUploads: 'own_items',
      canShareDocuments: true,
    });
    expect(await capabilitiesOn('milestones', MEMBER, own)).toMatchObject({
      workItemUploads: 'own_items',
      canShareDocuments: false,
    });
    expect(
      await capabilitiesOn('milestones', OUTSIDER, [
        ['documents.upload', 'all'],
        ['pm.work_item.progress', 'all'],
        ['project.milestone.write', 'all'],
      ]),
    ).toMatchObject({ workItemUploads: 'every_item', canShareDocuments: true });
  });

  it('keeps default PMO uploads on a project they are not on: the upload grant is route-level only', async () => {
    const pmo = Object.entries(DEFAULT_ROLE_PERMISSIONS.pmo) as [Permission, AccessScope][];
    for (const page of ['board', 'milestones', 'cycles'] as const) {
      expect(await capabilitiesOn(page, OUTSIDER, pmo), page).toMatchObject({
        workItemUploads: 'every_item',
        canShareDocuments: true,
      });
    }
  });

  it('needs work-item progress for a work-item upload, as the pm_work_item owner rule does', async () => {
    const caps = await capabilitiesOn('board', MEMBER, [
      ['project.read', 'own'],
      ['documents.upload', 'own'],
    ]);
    expect(caps.workItemUploads).toBe('none');
  });

  it('treats an assigned-scope grant as no grant on every page, as can() does for PM writes', async () => {
    const grants: [Permission, AccessScope][] = [
      ['documents.upload', 'assigned'],
      ['pm.work_item.write', 'assigned'],
      ['project.milestone.write', 'assigned'],
    ];
    for (const page of ['board', 'milestones', 'cycles'] as const) {
      expect(await capabilitiesOn(page, MEMBER, grants), page).toMatchObject({
        workItemUploads: 'none',
        canWriteWorkItems: false,
        canWriteMilestones: false,
      });
    }
  });
});
