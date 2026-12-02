import type { PortalProjectSummary } from '@bos/contracts';
import type { ComponentProps, ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';
import type { RawParams } from '@/lib/list-params';

import ProjectPage from './[id]/page';
import type { ProjectDetailView } from './_components/project-detail-view';
import ProjectsPage from './page';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  getMe: vi.fn(),
  listPortalProjects: vi.fn(),
  getPortalProject: vi.fn(),
  listPortalProjectMilestones: vi.fn(),
  listPortalProjectDocuments: vi.fn(),
  listPortalProjectComments: vi.fn(),
  listPortalChangeRequests: vi.fn(),
  listPortalUatSessions: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (href: string) => {
    throw new Error(`redirect ${href}`);
  },
  notFound: () => {
    throw new Error('not found');
  },
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => '/projects',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  getMe: m.getMe,
}));
vi.mock('@/lib/api-projects', async (original) => ({
  ...(await original<typeof import('@/lib/api-projects')>()),
  listPortalProjects: m.listPortalProjects,
  getPortalProject: m.getPortalProject,
  listPortalProjectMilestones: m.listPortalProjectMilestones,
  listPortalProjectDocuments: m.listPortalProjectDocuments,
  listPortalProjectComments: m.listPortalProjectComments,
  listPortalChangeRequests: m.listPortalChangeRequests,
  listPortalUatSessions: m.listPortalUatSessions,
}));
vi.mock('@/lib/portal-display', () => ({ getPortalDisplay: () => DEFAULT_PORTAL_DISPLAY }));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('./_components/project-detail-view', () => ({ ProjectDetailView: () => null }));

const project: PortalProjectSummary = {
  id: '52f8cfd7-a32c-4466-82e1-b3ce769314ae',
  code: 'PRJ-052',
  name: 'Warehouse opening',
  status: 'in_progress',
  plannedStart: '2026-11-03',
  plannedEnd: null,
  projectManagerName: 'Arun Shrestha',
  progressPct: 35,
};
const second: PortalProjectSummary = {
  ...project,
  id: 'a84fb6b3-a692-4c53-84af-5c1f6e763cec',
  code: 'PRJ-100',
  name: 'Office move',
  status: 'completed',
  projectManagerName: 'Rina Shah',
};
const session = { roles: ['customer_admin'], orgKind: 'customer' };
const list = async (raw: RawParams = {}) =>
  renderToStaticMarkup(await ProjectsPage({ searchParams: Promise.resolve(raw) }));
const detail = (id = project.id): Promise<ReactElement<ComponentProps<typeof ProjectDetailView>>> =>
  ProjectPage({ params: Promise.resolve({ id }) });

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.getSession.mockResolvedValue(session);
  m.getMe.mockResolvedValue({ permissions: [] });
  m.listPortalProjects.mockResolvedValue([project, second]);
  m.getPortalProject.mockResolvedValue(project);
  for (const fn of [
    m.listPortalProjectMilestones,
    m.listPortalProjectDocuments,
    m.listPortalProjectComments,
    m.listPortalChangeRequests,
    m.listPortalUatSessions,
  ]) {
    fn.mockResolvedValue([]);
  }
});

describe('customer project list', () => {
  it('shows linked projects, formatted dates, progress, and the instant filter controls', async () => {
    const html = await list();
    for (const value of [
      project.name,
      project.code,
      project.projectManagerName,
      'In progress',
      '03 Nov 2026',
      '35%',
      second.name,
      'Completed',
      'Search projects',
      'role="search"',
    ]) {
      expect(html).toContain(value);
    }
    expect(html).toContain(`href="/projects/${project.id}"`);
    expect(html).not.toContain('type="submit"');
  });

  it.each(['PRJ-05', 'wareHOUSE', 'SHRESTH'])(
    'searches across project fields with %s',
    async (q) => {
      const html = await list({ q, status: ['in_progress', 'on_hold'] });
      expect(html).toContain(project.name);
      expect(html).not.toContain(second.name);
    },
  );

  it('combines the status filter with search and clears only active filters', async () => {
    const html = await list({ q: 'warehouse', status: 'completed', view: 'cards' });
    expect(html).toContain('No projects match');
    expect(html).toContain('Clear filters');
    expect(html).toContain('href="/projects?view=cards"');
    expect(html).not.toContain('No projects yet');
  });

  it('shows a distinct first-use state even with a search on the URL', async () => {
    m.listPortalProjects.mockResolvedValue([]);
    const html = await list({ q: 'missing' });
    expect(html).toContain('No projects yet');
    expect(html).not.toContain('Clear filters');
  });

  it('retains the list return location when signed out', async () => {
    m.getSession.mockResolvedValue(null);
    await expect(list()).rejects.toThrow('redirect /auth/login?returnTo=%2Fprojects');
    expect(m.listPortalProjects).not.toHaveBeenCalled();
  });

  it.each([
    [401, '/auth/login?returnTo=%2Fprojects'],
    [403, '/no-access'],
  ] as const)('handles API status %i', async (status, to) => {
    m.listPortalProjects.mockRejectedValue(new ApiError(status, 'Denied'));
    await expect(list()).rejects.toThrow(`redirect ${to}`);
  });
});

describe('customer project detail route', () => {
  it('rejects malformed IDs before reading the project', async () => {
    await expect(detail('invalid')).rejects.toThrow('not found');
    expect(m.getPortalProject).not.toHaveBeenCalled();
  });

  it.each([403, 404])('gives the same unavailable page on %i', async (status) => {
    m.getPortalProject.mockRejectedValue(new ApiError(status, 'Unavailable'));
    await expect(detail()).rejects.toThrow('not found');
  });

  it('keeps the project readable when only its discussion is refused', async () => {
    m.listPortalProjectComments.mockRejectedValue(new ApiError(403, 'Forbidden'));
    const view = await detail();
    expect(view.props.project).toEqual(project);
    expect(view.props.comments).toEqual([]);
  });

  it('retains the detail URL for both missing and expired sessions', async () => {
    const to = `redirect /auth/login?returnTo=%2Fprojects%2F${project.id}`;
    m.getSession.mockResolvedValueOnce(null);
    await expect(detail()).rejects.toThrow(to);
    m.getMe.mockRejectedValue(new ApiError(401, 'Sign in'));
    await expect(detail()).rejects.toThrow(to);
  });

  it('uses individual live grants even if the stored role is administrator', async () => {
    m.getMe.mockResolvedValue({
      permissions: [
        { permission: 'portal.document.upload' },
        { permission: 'portal.change_request.submit' },
      ],
    });
    const view = await detail();
    expect(view.props.capabilities).toEqual({
      canSignOff: false,
      canApproveCr: false,
      canSubmitCr: true,
      canUpload: true,
      canComment: false,
    });
    for (const fn of [
      m.getPortalProject,
      m.listPortalProjectMilestones,
      m.listPortalProjectDocuments,
      m.listPortalProjectComments,
      m.listPortalChangeRequests,
      m.listPortalUatSessions,
    ]) {
      expect(fn).toHaveBeenCalledWith(session, project.id);
    }
  });

  it.each([
    ['customer_admin', true],
    ['customer_user', false],
  ] as const)('uses the %s role when grants are unavailable', async (role, allowed) => {
    m.getSession.mockResolvedValue({ ...session, roles: [role] });
    m.getMe.mockRejectedValue(new ApiError(503, 'Unavailable'));
    const view = await detail();
    expect(view.props.capabilities.canSignOff).toBe(allowed);
    expect(view.props.capabilities.canApproveCr).toBe(allowed);
  });
});
