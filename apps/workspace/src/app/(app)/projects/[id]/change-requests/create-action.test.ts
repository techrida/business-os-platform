import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writeChangeRequest } from './actions';

const mocks = vi.hoisted(() => ({
  create: vi.fn<(session: unknown, body: unknown, key: string) => Promise<{ id: string }>>(),
  project: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/api-projects', () => ({ getProject: mocks.project }));
vi.mock('./access', () => ({ projectAccess: vi.fn().mockResolvedValue({ canCreate: true }) }));
vi.mock('@/lib/api-cr-uat', () => ({ createChangeRequest: mocks.create }));

const projectId = '00000000-0000-4000-8000-000000000001';
const key = '00000000-0000-4000-8000-000000000002';
const body = {
  projectId,
  title: 'More reporting',
  description: 'Extra reports',
  reason: 'Customer asked',
  documentIds: [],
};

describe('Create action retry key', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.project.mockResolvedValue({ id: projectId });
    mocks.create.mockResolvedValue({ id: 'created' });
  });
  it('forwards the supplied key unchanged on each retry', async () => {
    await writeChangeRequest(projectId, 'create', null, body, key);
    await writeChangeRequest(projectId, 'create', null, body, key);
    expect(mocks.create.mock.calls.map((call) => call[2])).toEqual([key, key]);
  });
  it('rejects a non-UUID before creating', async () => {
    const result = await writeChangeRequest(projectId, 'create', null, body, 'not-a-uuid');
    expect(result).toHaveProperty('error');
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
