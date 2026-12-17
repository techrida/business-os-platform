import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import { listEmployeeDocuments } from './api-employee-documents';
import { __resetEnvForTests } from './env';
import type { Session } from './session';

vi.mock('server-only', () => ({}));

const session: Session = {
  id: 'A'.repeat(43),
  sub: '00000000-0000-4000-8000-000000000001',
  orgId: '00000000-0000-4000-8000-000000000002',
  orgKind: 'staff',
  roles: ['hr'],
  accessToken: 'token-1',
  accessExp: 2_000_000_000,
  createdAt: 1_700_000_000,
  lastSeenAt: 1_700_000_000,
};
const fetchMock = vi.fn<typeof fetch>();

describe('api-employee-documents', () => {
  beforeEach(() => {
    vi.stubEnv('API_BASE_URL', 'http://api.test');
    __resetEnvForTests();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    __resetEnvForTests();
  });

  it.each(['.', '..'])('rejects %s path segment with ApiError(404) without calling fetch', (id) => {
    let thrown: unknown;
    try {
      void listEmployeeDocuments(session, id);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ApiError);
    expect((thrown as ApiError).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
