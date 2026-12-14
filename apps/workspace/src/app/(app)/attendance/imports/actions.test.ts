import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const cache = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock('next/cache', () => cache);
const navigation = vi.hoisted(() => ({
  // The real `redirect` throws; so does this, so the code after it never runs.
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock('next/navigation', () => navigation);
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const auth = vi.hoisted(() => ({ requireStaffSession: vi.fn() }));
vi.mock('@/lib/bff', () => auth);
const api = vi.hoisted(() => ({
  commitAttendanceImport: vi.fn(),
  discardAttendanceImport: vi.fn(),
  resolveAttendanceImportError: vi.fn(),
  ignoreAttendanceImportError: vi.fn(),
}));
vi.mock('@/lib/api-attendance-imports', () => api);

const { commitImportAction } = await import('./actions');

const ID = '11111111-1111-4111-8111-111111111111';

const form = (values: Record<string, string>): FormData => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

const errorBody = (code: string, message: string) => ({
  error: { code, message, correlationId: 'c1' },
});

beforeEach(() => {
  vi.clearAllMocks();
  auth.requireStaffSession.mockResolvedValue(session);
});

describe('import actions', () => {
  it('PA1 commit sends the version and keeps the API message on refusal', async () => {
    api.commitAttendanceImport.mockResolvedValueOnce({ id: ID });
    await expect(commitImportAction(form({ id: ID, expectedVersion: '1' }))).rejects.toThrow(
      `REDIRECT:/attendance/imports/${ID}`,
    );
    expect(auth.requireStaffSession).toHaveBeenCalledWith(`/attendance/imports/${ID}`);
    expect(api.commitAttendanceImport).toHaveBeenCalledWith(session, ID, 1);

    api.commitAttendanceImport.mockRejectedValueOnce(
      new ApiError(
        409,
        'x',
        errorBody('import_not_previewed', 'This import is no longer waiting to be committed.'),
      ),
    );
    await expect(commitImportAction(form({ id: ID, expectedVersion: '1' }))).rejects.toThrow(
      `REDIRECT:/attendance/imports/${ID}?error=This%20import%20is%20no%20longer%20waiting%20to%20be%20committed.`,
    );
    expect(api.commitAttendanceImport).toHaveBeenCalledTimes(2);
  });
});
