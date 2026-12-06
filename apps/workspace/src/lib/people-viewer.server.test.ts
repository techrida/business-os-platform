import { beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from './api';
import { getMyEmployee } from './api-employees';
import { getGrants, type Grants } from './grants';
import { loadPeopleViewer } from './people-viewer.server';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./grants', () => ({ getGrants: vi.fn() }));
vi.mock('./api-employees', () => ({ getMyEmployee: vi.fn() }));

const session = { accessToken: 'eyJ.secret-access-token.sig' } as Session;
const grants: Grants = new Map([['employee.read', 'own']]);
const employee = {
  id: 'e1',
  displayName: 'Anita Break',
  legalName: 'Anita Break',
  preferredName: null,
  positionTitle: null,
  departmentId: null,
  departmentName: null,
  manager: null,
};

beforeEach(() => {
  vi.mocked(getGrants).mockReset().mockResolvedValue(grants);
  vi.mocked(getMyEmployee).mockReset();
});

it("the viewer carries the grants and the caller's employee id", async () => {
  vi.mocked(getMyEmployee).mockResolvedValue({
    employee,
    bankAccounts: [],
    lineManager: null,
    directReportCount: 0,
  });

  await expect(loadPeopleViewer(session)).resolves.toEqual({
    grants,
    employeeId: 'e1',
    directReportCount: 0,
  });
  expect(getGrants).toHaveBeenCalledWith(session);
  expect(getMyEmployee).toHaveBeenCalledWith(session);
});

it('a caller with no record or a 403 gets no employee id; other errors are thrown', async () => {
  vi.mocked(getMyEmployee).mockResolvedValueOnce({
    employee: null,
    bankAccounts: [],
    lineManager: null,
    directReportCount: 0,
  });
  await expect(loadPeopleViewer(session)).resolves.toMatchObject({ employeeId: null });

  vi.mocked(getMyEmployee).mockRejectedValueOnce(new ApiError(403, 'forbidden'));
  await expect(loadPeopleViewer(session)).resolves.toEqual({
    grants,
    employeeId: null,
    directReportCount: 0,
  });

  vi.mocked(getMyEmployee).mockRejectedValueOnce(new ApiError(500, 'boom'));
  await expect(loadPeopleViewer(session)).rejects.toMatchObject({ status: 500 });
});
