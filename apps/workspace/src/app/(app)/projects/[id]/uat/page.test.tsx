// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn().mockResolvedValue({ accessToken: 'test' }),
}));
vi.mock('@/lib/api-projects', () => ({ getProject: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/api-pm', () => ({
  listMilestones: vi.fn().mockResolvedValue({ items: [] }),
  getPmDocument: vi.fn(),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: vi.fn().mockResolvedValue(new Map()),
  grantScope: vi.fn(),
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/api-cr-uat', () => ({ listUatSessions: vi.fn() }));
vi.mock('@/lib/api-kernel', () => ({ getApprovalRequest: vi.fn() }));
vi.mock('@/lib/business-labels', () => ({ userNames: vi.fn().mockResolvedValue(new Map()) }));
vi.mock('./_components/uat-view', () => ({
  UatView: (props: { files: Record<string, unknown> }) => `files:${JSON.stringify(props.files)}`,
}));
import { ApiError } from '@/lib/api';
import { listUatSessions } from '@/lib/api-cr-uat';
import { getPmDocument } from '@/lib/api-pm';
import UatPage from './page';

it('renders an inline access alert when reading UAT packages is forbidden', async () => {
  vi.mocked(listUatSessions).mockRejectedValueOnce(new ApiError(403, 'Forbidden'));
  const markup = renderToStaticMarkup(
    await UatPage({ params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }) }),
  );
  expect(markup).toContain('role="alert"');
  expect(markup).toContain('You do not have access to UAT on this project.');
});

it('shows a missing package document as unavailable instead of failing the page', async () => {
  vi.mocked(listUatSessions).mockResolvedValueOnce([
    { id: 'session', documentIds: ['gone'], observations: [] } as never,
  ]);
  vi.mocked(getPmDocument).mockRejectedValueOnce(new ApiError(404, 'Not found'));
  const markup = renderToStaticMarkup(
    await UatPage({ params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }) }),
  );
  expect(markup).toContain('files:{&quot;gone&quot;:null}');
});
