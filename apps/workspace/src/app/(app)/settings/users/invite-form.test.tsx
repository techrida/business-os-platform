import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ useActionState: vi.fn() }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react')>()),
  useActionState: mocks.useActionState,
}));
vi.mock('./actions', () => ({ inviteUserAction: vi.fn() }));

import { InviteForm } from './invite-form';

describe('employee follow-up after inviting a user', () => {
  beforeEach(() =>
    mocks.useActionState.mockReturnValue([
      { status: 'ok', message: 'Invitation sent.', createdId: 'u1' },
      vi.fn(),
      false,
    ]),
  );
  it('offers Create employee record only when the invite form permits it', () => {
    const allowed = renderToStaticMarkup(<InviteForm canCreateEmployee />);
    expect(allowed).toContain('Create employee record');
    expect(allowed).toContain('/people/new?userId=u1');
    const denied = renderToStaticMarkup(<InviteForm />);
    expect(denied).not.toContain('Create employee record');
  });
});
