// The template step action takes its arguments from the browser, so `action` must be one of the three steps
// before it reaches the API path.
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
vi.mock('../../guard', () => ({ requireSection: () => Promise.resolve(session) }));
const api = vi.hoisted(() => ({
  createDocumentTemplate: vi.fn(),
  discardDocumentTemplate: vi.fn(),
  documentTemplateAction: vi.fn(),
  updateDocumentTemplate: vi.fn(),
}));
vi.mock('@/lib/api-templates', () => api);

const { templateStepAction } = await import('./actions');

const ID = '00000000-0000-4000-8000-0000000000c1';

beforeEach(() => vi.clearAllMocks());

describe('templateStepAction', () => {
  it('publishes with the expected version', async () => {
    api.documentTemplateAction.mockResolvedValue({ id: ID });
    expect(await templateStepAction(ID, 2, 'publish')).toEqual({ ok: true, template: { id: ID } });
    expect(api.documentTemplateAction).toHaveBeenCalledWith(session, ID, 'publish', 2);
  });

  it('refuses a step other than publish, set-default or retire without calling the API', async () => {
    const fromBrowser: string = '../../admin';
    const result = await templateStepAction(ID, 2, fromBrowser as 'publish');
    expect(result.ok).toBe(false);
    expect(api.documentTemplateAction).not.toHaveBeenCalled();
  });
});
