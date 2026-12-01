import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writeChangeRequest } from './actions';

const { projectId, ...mocks } = vi.hoisted(() => ({
  projectId: '00000000-0000-4000-8000-000000000001',
  assess: vi.fn(),
  access: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/bff', () => ({ requireStaffSession: vi.fn().mockResolvedValue({}) }));
vi.mock('@/lib/api-projects', () => ({ getProject: vi.fn().mockResolvedValue({ id: projectId }) }));
vi.mock('./access', () => ({ projectAccess: mocks.access }));
vi.mock('@/lib/api-cr-uat', () => ({
  assessChangeRequest: mocks.assess,
  getChangeRequest: vi.fn().mockResolvedValue({ projectId }),
}));

const crId = '00000000-0000-4000-8000-000000000002';
const body = {
  expectedVersion: 1,
  scopeImpact: 'Reports',
  effortHours: '5',
  timelineImpactDays: 0,
  budgetImpact: 'None',
  pricing: 'non_priced',
  currency: null,
  amount: null,
  nprEquivalent: null,
  internalCostImpactNpr: '1000',
  marginImpactPct: '10',
};

describe('Assess action cost fields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assess.mockResolvedValue({ id: crId });
  });
  it('drops cost fields a caller without the cost read sends', async () => {
    mocks.access.mockResolvedValue({ canAssess: true, canReadCost: false });
    await writeChangeRequest(projectId, 'assess', crId, body);
    const sent = mocks.assess.mock.calls[0]![2] as Record<string, unknown>;
    expect(sent).not.toHaveProperty('internalCostImpactNpr');
    expect(sent).not.toHaveProperty('marginImpactPct');
    expect(sent).toHaveProperty('scopeImpact', 'Reports');
  });
  it('forwards cost fields for a cost reader', async () => {
    mocks.access.mockResolvedValue({ canAssess: true, canReadCost: true });
    await writeChangeRequest(projectId, 'assess', crId, body);
    expect(mocks.assess.mock.calls[0]![2]).toMatchObject({
      internalCostImpactNpr: '1000',
      marginImpactPct: '10',
    });
  });
});
