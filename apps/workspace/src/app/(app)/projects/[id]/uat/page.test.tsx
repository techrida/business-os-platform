// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn().mockResolvedValue({ accessToken: 'test' }),
}));
vi.mock('@/lib/api-projects', () => ({ getProject: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/api-pm', () => ({ listMilestones: vi.fn().mockResolvedValue({ items: [] }) }));
vi.mock('@/lib/grants', () => ({
  getGrants: vi.fn().mockResolvedValue(new Map()),
  grantScope: vi.fn(),
}));
vi.mock('@/lib/live-permissions', () => ({ getMeOrNull: vi.fn().mockResolvedValue(null) }));
vi.mock('@/lib/api-cr-uat', () => ({ listUatSessions: vi.fn() }));
vi.mock('@/lib/api-kernel', () => ({ getApprovalRequest: vi.fn() }));
vi.mock('@/lib/business-labels', () => ({ userNames: vi.fn().mockResolvedValue(new Map()) }));
vi.mock('./_components/uat-view', () => ({ UatView: () => null }));
import { ApiError } from '@/lib/api';
import { listUatSessions } from '@/lib/api-cr-uat';
import UatPage from './page';

it('renders an inline access alert when reading UAT packages is forbidden', async () => {
  vi.mocked(listUatSessions).mockRejectedValueOnce(new ApiError(403, 'Forbidden'));
  const markup = renderToStaticMarkup(
    await UatPage({ params: Promise.resolve({ id: '00000000-0000-4000-8000-000000000001' }) }),
  );
  expect(markup).toContain('role="alert"');
  expect(markup).toContain('You do not have access to UAT on this project.');
});
