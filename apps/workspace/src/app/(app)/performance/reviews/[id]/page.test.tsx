import type {
  PerformanceReviewDto,
  PerformanceReviewPartDto,
  PerformanceTemplateSpec,
} from '@bos/contracts';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
  usePathname: () => '/performance/reviews/x',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['employee'] } as Session;
const bff = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => bff);
const people = vi.hoisted(() => ({ loadPeopleViewer: vi.fn() }));
vi.mock('@/lib/people-viewer.server', () => people);
const api = vi.hoisted(() => ({
  getPerformanceReview: vi.fn(),
  listReviewProjectOptions: vi.fn(),
}));
vi.mock('@/lib/api-performance', () => api);
const actions = vi.hoisted(() => ({
  reviewPartAction: vi.fn(),
  saveGoalsAction: vi.fn(),
  invitePmAction: vi.fn(),
  moderateAction: vi.fn(),
  releaseAction: vi.fn(),
  acknowledgeAction: vi.fn(),
  finaliseAction: vi.fn(),
  addendumAction: vi.fn(),
}));
vi.mock('@/app/(app)/performance/reviews/[id]/actions', () => actions);

const { default: PerformanceReviewPage } = await import('./page');

const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

const REVIEW = '00000000-0000-4000-8000-0000000000d1';
const CYCLE = '00000000-0000-4000-8000-0000000000c1';
const EMP = '00000000-0000-4000-8000-0000000000e1';
const MGR = '00000000-0000-4000-8000-0000000000e2';
const P1 = '00000000-0000-4000-8000-0000000000a1';
const AT = '2026-12-07T06:00:00.000Z';

const EMP_REF = { id: EMP, employeeNo: 'E-001', displayName: 'Anita Break', userId: null };
const MGR_REF = { id: MGR, employeeNo: 'E-002', displayName: 'Bikash Manager', userId: null };

const SPEC: PerformanceTemplateSpec = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Well below expectations' },
      { value: 2, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 4, label: 'Above expectations' },
      { value: 5, label: 'Well above expectations' },
    ],
  },
  sections: [
    {
      id: 'overall',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        {
          id: 'overall_rating',
          label: 'Overall rating',
          kind: 'rating',
          required: true,
          weight: null,
        },
        {
          id: 'highlights',
          label: 'Highlights of the period',
          kind: 'text',
          required: true,
          weight: null,
        },
      ],
    },
    {
      id: 'project_work',
      title: 'Project work',
      answeredBy: ['pm_feedback'],
      questions: [
        {
          id: 'collaboration',
          label: 'How was working together?',
          kind: 'text',
          required: true,
          weight: null,
        },
      ],
    },
  ],
  goalsEnabled: true,
};

const selfPart: PerformanceReviewPartDto = {
  id: '00000000-0000-4000-8000-0000000000f1',
  partKind: 'self',
  author: EMP_REF,
  projectId: null,
  projectName: null,
  answers: {
    overall_rating: { rating: 4, text: null },
    highlights: { rating: null, text: 'Great work' },
  },
  status: 'submitted',
  submittedAt: AT,
  version: 2,
};

const review: PerformanceReviewDto = {
  id: REVIEW,
  cycleId: CYCLE,
  cycleName: 'Annual review 2026',
  cycleStatus: 'self_review',
  employee: EMP_REF,
  manager: MGR_REF,
  status: 'self_submitted',
  spec: SPEC,
  parts: [selfPart],
  goals: [],
  attachmentDocumentIds: [],
  releasedAt: null,
  acknowledgedAt: null,
  acknowledgementComment: null,
  employeeDisagrees: false,
  finalisedAt: null,
  contentSha256: null,
  version: 3,
};

const viewer = (employeeId: string | null, canManage = false) => {
  const grants = new Map<string, string>([
    ['performance.read', canManage ? 'all' : 'own'],
    ['performance.respond', 'own'],
  ]);
  if (canManage) grants.set('performance.manage', 'all');
  return { grants, employeeId, directReportCount: 0 };
};

const render = async () =>
  renderToStaticMarkup(
    (await PerformanceReviewPage({
      params: Promise.resolve({ id: REVIEW }),
      searchParams: Promise.resolve({}),
    })) as ReactElement,
  );

beforeEach(() => {
  vi.clearAllMocks();
  bff.requireStaffSession.mockResolvedValue(session);
  api.getPerformanceReview.mockResolvedValue(review);
  api.listReviewProjectOptions.mockResolvedValue([
    {
      projectId: P1,
      projectCode: 'PRJ-1',
      projectName: 'Intake portal',
      projectManager: {
        id: '00000000-0000-4000-8000-0000000000e3',
        employeeNo: 'E-003',
        displayName: 'Prakash PM',
        userId: null,
      },
      invited: false,
    },
  ]);
});

describe('Performance review page', () => {
  it('PG2 the review page shows the employee "Not released yet." and the manager a form', async () => {
    people.loadPeopleViewer.mockResolvedValue(viewer(EMP));
    const employeeHtml = await render();
    const employeeText = visible(employeeHtml);
    expect(employeeText).toContain('Review: Anita Break, Annual review 2026');
    expect(employeeText).toContain('4 · Above expectations');
    expect(employeeText).toContain('Great work');
    expect(employeeText).toContain('Not released yet.');
    expect(api.listReviewProjectOptions).not.toHaveBeenCalled();
    expect(employeeText).not.toContain('Invite project manager');

    people.loadPeopleViewer.mockResolvedValue(viewer(MGR));
    const managerHtml = await render();
    const managerText = visible(managerHtml);
    expect(managerText).toContain('Manager evaluation');
    expect(managerText).toContain('Save');
    expect(managerText).toContain('Submit');
    expect(managerText).toContain('Invite project manager');
    expect(api.listReviewProjectOptions).toHaveBeenCalledWith(session, REVIEW);
  });

  it('PG3 the review page shows moderation, acknowledgement and the frozen record by state', async () => {
    const managerPart: PerformanceReviewPartDto = {
      ...selfPart,
      id: '00000000-0000-4000-8000-0000000000f2',
      partKind: 'manager',
      author: MGR_REF,
    };
    const released: PerformanceReviewDto = {
      ...review,
      status: 'released',
      cycleStatus: 'released',
      parts: [selfPart, managerPart],
      managerRating: '4.00',
      finalRating: '3.50',
      moderationNote: null,
      releasedAt: AT,
    };
    api.getPerformanceReview.mockResolvedValue(released);
    people.loadPeopleViewer.mockResolvedValue(viewer(EMP));
    const employeeText = visible(await render());
    expect(employeeText).toContain('Acknowledge');
    expect(employeeText).toContain('Final rating');

    api.getPerformanceReview.mockResolvedValue({ ...released, status: 'moderated' });
    people.loadPeopleViewer.mockResolvedValue(viewer(null, true));
    const hrText = visible(await render());
    expect(hrText).toContain('Moderation');
    expect(hrText).toContain('Release');

    api.getPerformanceReview.mockResolvedValue({
      ...released,
      status: 'finalised',
      finalisedAt: AT,
      contentSha256: 'a'.repeat(64),
    });
    people.loadPeopleViewer.mockResolvedValue(viewer(MGR, true));
    const finalText = visible(await render());
    expect(finalText).toContain('Final');
    expect(finalText).toContain('Content fingerprint (SHA-256)');
    expect(finalText).toContain('Add addendum');
    const finalHtml = await render();
    const buttons = [...finalHtml.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map((match) =>
      visible(match[1] ?? ''),
    );
    expect(buttons).not.toContain('Release');
    expect(buttons).not.toContain('Finalise');
    expect(buttons).not.toContain('Moderate');
  });
});
