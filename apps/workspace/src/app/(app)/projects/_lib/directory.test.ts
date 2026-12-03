import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { listUsers } from '@/lib/api-admin';
import { getMemoDirectory } from '@/lib/api-kernel';
import type { Session } from '@/lib/session';

import { projectPeople } from './directory';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/api-kernel', () => ({ getMemoDirectory: vi.fn() }));
vi.mock('@/lib/api-admin', () => ({ listUsers: vi.fn() }));
vi.mock('@/components/p2/customers/api', () => ({ listCustomers: vi.fn() }));

const SHOWN = '11111111-1111-4111-8111-111111111111';
const HIDDEN = '22222222-2222-4222-8222-222222222222';

beforeEach(() => vi.resetAllMocks());

describe('PROD-U31: projectPeople, the add-person options', () => {
  it('never offers a hidden person from the memo directory fallback', async () => {
    vi.mocked(listUsers).mockRejectedValue(new ApiError(403, 'Denied'));
    vi.mocked(getMemoDirectory).mockResolvedValue({
      people: [
        { userId: SHOWN, name: 'Shown', jobTitle: null, department: null, canApprove: false },
        {
          userId: HIDDEN,
          name: 'Setup Admin',
          jobTitle: null,
          department: null,
          canApprove: true,
          hidden: true,
        } as never,
      ],
      organizationId: SHOWN,
      organizationName: 'Org',
      currentUserId: SHOWN,
      departmentId: null,
      departments: [],
    });
    const ids = (await projectPeople({} as Session)).map((p) => p.id);
    expect(ids).toEqual([SHOWN]);
  });
});
