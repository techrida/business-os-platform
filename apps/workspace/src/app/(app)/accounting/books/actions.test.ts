import { beforeEach, expect, it, vi } from 'vitest';

import { openBooksAction } from './actions';

vi.mock('server-only', () => ({}));

const mocks = vi.hoisted(() => ({
  requireStaffSession: vi.fn(),
  getPermissionCheck: vi.fn(),
  openBooks: vi.fn(),
  peekSession: vi.fn(),
  isStepUpRequired: vi.fn(),
  redirectToStepUp: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/bff', () => ({
  requireStaffSession: mocks.requireStaffSession,
  isStepUpRequired: mocks.isStepUpRequired,
  redirectToStepUp: mocks.redirectToStepUp,
}));
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: mocks.getPermissionCheck }));
vi.mock('@/lib/session', () => ({ peekSession: mocks.peekSession }));
vi.mock('@/lib/api-gl-books', () => ({ openBooks: mocks.openBooks }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireStaffSession.mockResolvedValue({
    id: 'session-1',
    orgId: '00000000-0000-4000-8000-000000000001',
  });
  mocks.getPermissionCheck.mockResolvedValue(() => true);
  mocks.peekSession.mockResolvedValue({ idToken: 'fresh-id-token' });
  mocks.isStepUpRequired.mockImplementation((error: unknown) => error === stepUp);
  mocks.redirectToStepUp.mockImplementation(() => {
    throw new Error('redirected to sign-in');
  });
});

const stepUp = new Error('step up required');

it('redirects to a fresh sign-in when opening the books needs step-up', async () => {
  mocks.openBooks.mockRejectedValue(stepUp);
  const form = new FormData();
  form.set('expectedVersion', '3');
  form.set('confirmText', 'OPEN THE BOOKS');
  form.set('idempotencyKey', 'book-open-key');

  await expect(openBooksAction({ key: 'old-key' }, form)).rejects.toThrow('redirected to sign-in');
  expect(mocks.peekSession).toHaveBeenCalledWith('session-1');
  expect(mocks.openBooks).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'session-1' }),
    { expectedVersion: 3, confirmText: 'OPEN THE BOOKS' },
    'book-open-key',
    'fresh-id-token',
  );
  expect(mocks.redirectToStepUp).toHaveBeenCalledWith('/accounting/books');
});
