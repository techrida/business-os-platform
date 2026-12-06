import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const session = { accessToken: 't', orgKind: 'staff', roles: ['hr'] } as Session;
const guard = vi.hoisted(() => ({ requireSection: vi.fn() }));
vi.mock('../../guard', () => guard);
const api = vi.hoisted(() => ({
  createPerformanceTemplate: vi.fn(),
  savePerformanceTemplateVersion: vi.fn(),
  publishPerformanceTemplateVersion: vi.fn(),
}));
vi.mock('@/lib/api-performance', () => api);

const { createTemplateAction, publishVersionAction } = await import('./actions');
const { IDLE, ok } = await import('../../action-state');

const TEMPLATE = '00000000-0000-4000-8000-0000000000b1';
const VERSION = '00000000-0000-4000-8000-0000000000b2';
const SPEC = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 5, label: 'Exceeds expectations' },
    ],
  },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        { id: 'q1', label: 'Overall rating', kind: 'rating', required: true, weight: null },
        { id: 'q2', label: 'Highlights of the period', kind: 'text', required: true, weight: null },
      ],
    },
  ],
  goalsEnabled: true,
};

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

beforeEach(() => {
  vi.clearAllMocks();
  guard.requireSection.mockResolvedValue(session);
});

describe('performance template actions', () => {
  it('PA1 create and publish send the right bodies and show a taken name under the field', async () => {
    api.createPerformanceTemplate.mockRejectedValue(
      new ApiError(409, 'POST /v1/performance/templates failed with 409', {
        error: {
          code: 'template_name_taken',
          message: 'A template with this name already exists.',
          correlationId: 'c1',
        },
      }),
    );
    const created = await createTemplateAction(
      IDLE,
      form({ name: 'Annual', spec: JSON.stringify(SPEC) }),
    );
    expect(guard.requireSection).toHaveBeenCalledWith('people.performance-templates');
    expect(api.createPerformanceTemplate).toHaveBeenCalledWith(session, {
      name: 'Annual',
      spec: SPEC,
    });
    expect(created.status).toBe('error');
    expect(created.message).toBe('A template with this name already exists.');
    expect(created.fieldErrors?.name).toBe('A template with this name already exists.');
    expect(created.fields?.name).toBe('Annual');

    api.publishPerformanceTemplateVersion.mockResolvedValue({});
    const published = await publishVersionAction(
      IDLE,
      form({ id: TEMPLATE, versionId: VERSION, expectedVersion: '2' }),
    );
    expect(api.publishPerformanceTemplateVersion).toHaveBeenCalledWith(
      session,
      TEMPLATE,
      VERSION,
      2,
    );
    expect(published).toEqual(ok('Published.'));
  });
});
