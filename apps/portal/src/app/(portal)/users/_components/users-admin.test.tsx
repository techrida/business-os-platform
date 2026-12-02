// @vitest-environment jsdom
import type { PortalCompanyUser } from '@bos/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import buttonStyles from '@/components/ui/button.module.css';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';
import { UsersAdmin } from './users-admin';

const colleague: PortalCompanyUser = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Jan Rai',
  email: 'jan@example.test',
  status: 'active',
  role: 'customer_user',
  invitedAt: '2026-11-30T07:00:00Z',
  lastLoginAt: null,
};
const fetchMock = vi.fn<typeof fetch>();
let host: HTMLDivElement;
let root: Root;
function interact(action: () => void) {
  return act(() => Promise.resolve(action()));
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock.mockReset());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await interact(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(
  users: PortalCompanyUser[] = [colleague],
  currentUserId: string | null = null,
) {
  await interact(() =>
    root.render(
      <UsersAdmin
        initialUsers={users}
        currentUserId={currentUserId}
        display={DEFAULT_PORTAL_DISPLAY}
      />,
    ),
  );
}
function button(label: string, scope: Element = host) {
  const found = [...scope.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}
async function click(label: string, scope: Element = host) {
  await interact(() => button(label, scope).click());
}
async function chooseAdmin() {
  const select = host.querySelector('dialog select')!;
  await interact(() => {
    (select as HTMLSelectElement).value = 'customer_admin';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.querySelector<HTMLInputElement>('[name=role]')?.value).toBe('customer_admin');
}
function inviteDetails() {
  for (const [name, value] of Object.entries({
    givenName: 'Jan',
    familyName: 'Rai',
    email: colleague.email,
  })) {
    host.querySelector<HTMLInputElement>(`[name=${name}]`)!.value = value;
  }
}
it('validates invite fields, explains conflicts, and sends a keyed invitation', async () => {
  await render([]);
  await click('Invite user');
  await click('Send invitation');
  expect(host.querySelectorAll('input[aria-invalid=true]')).toHaveLength(3);
  expect(fetchMock).not.toHaveBeenCalled();
  inviteDetails();
  await chooseAdmin();
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: 'Invitation already exists.' }, { status: 409 }),
  );
  await click('Send invitation');
  expect(host.querySelector('dialog [role=alert]')?.textContent).toContain(
    'Invitation already exists.',
  );
  host.querySelector<HTMLInputElement>('[name=email]')!.value = 'jan.rai@example.test';
  fetchMock.mockResolvedValueOnce(
    Response.json({
      ...colleague,
      email: 'jan.rai@example.test',
      role: 'customer_admin',
      status: 'invited',
    }),
  );
  await click('Send invitation');
  const [url, init] = fetchMock.mock.calls[1]!;
  expect(url).toBe('/api/users');
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('Idempotency-Key')).toMatch(/^[a-f0-9-]{36}$/i);
  expect(JSON.parse(typeof init?.body === 'string' ? init.body : '')).toEqual({
    givenName: 'Jan',
    familyName: 'Rai',
    email: 'jan.rai@example.test',
    role: 'customer_admin',
  });
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.querySelector('tbody')?.textContent).toContain('jan.rai@example.test');
  expect(host.textContent).toContain('Invitation sent.');
});
it.each([
  ['active', 'Deactivate', 'disabled'],
  ['disabled', 'Reactivate', 'active'],
] as const)('confirms changes to an %s account', async (status, label, next) => {
  await render([{ ...colleague, status }]);
  await click(label);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.querySelector('dialog')?.textContent).toContain(colleague.displayName);
  fetchMock.mockResolvedValueOnce(Response.json({ ...colleague, status: next }));
  await click(label, host.querySelector('dialog footer')!);
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/users/${colleague.id}`,
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ status: next }) }),
  );
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.querySelector('tbody')?.textContent).toContain(
    next === 'active' ? 'Deactivate' : 'Reactivate',
  );
});
it('changes the selected role and updates the row', async () => {
  await render();
  await click('Change role');
  await chooseAdmin();
  fetchMock.mockResolvedValueOnce(Response.json({ ...colleague, role: 'customer_admin' }));
  await click('Save role');
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/users/${colleague.id}`,
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ role: 'customer_admin' }) }),
  );
  expect(host.querySelector('tbody')?.textContent).toContain('Customer admin');
});
it.each([
  ['self', 'Change role', 'You cannot change your own role.'],
  ['self', 'Deactivate', 'You cannot deactivate your own account.'],
  ['last', 'Change role', 'Your company must keep at least one active administrator.'],
  ['last', 'Deactivate', 'Your company must keep at least one active administrator.'],
  [
    'invited',
    'Deactivate',
    'Invited accounts must complete sign-in before their status can change.',
  ],
])('explains the disabled %s account action %s', async (guard, label, reason) => {
  await render(
    [{ ...colleague, role: 'customer_admin', status: guard === 'invited' ? 'invited' : 'active' }],
    guard === 'self' ? colleague.id : null,
  );
  const blocked = button(label);
  expect(blocked.disabled).toBe(true);
  if (guard === 'invited') expect(button('Change role').disabled).toBe(false);
  await interact(() => blocked.parentElement!.focus());
  expect(document.querySelector('[role=tooltip]')?.textContent).toBe(reason);
  expect(fetchMock).not.toHaveBeenCalled();
});
const invitee: PortalCompanyUser = { ...colleague, status: 'invited' };
it('offers Cancel invitation on an invited row only, with the reason on any other', async () => {
  await render([invitee, { ...colleague, id: '22222222-2222-4222-8222-222222222222' }]);
  const [live, off] = [...host.querySelectorAll('tbody tr')].map((row) =>
    button('Cancel invitation', row),
  );
  expect(live!.disabled).toBe(false);
  expect(off!.disabled).toBe(true);
  await interact(() => off!.parentElement!.focus());
  expect(document.querySelector('[role=tooltip]')?.textContent).toBe(
    'Only invitations that haven’t been accepted can be cancelled.',
  );
});
it('asks before cancelling an invitation, then removes the row and confirms', async () => {
  await render([invitee]);
  await click('Cancel invitation');
  const dialog = host.querySelector('dialog')!;
  expect(dialog.textContent).toContain('Cancel invitation?');
  expect(dialog.textContent).toContain(
    'Jan Rai won’t be able to use their invitation link. You can invite them again later.',
  );
  expect(button('Keep invitation', dialog)).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await click('Cancel invitation', host.querySelector('dialog footer')!);
  expect(fetchMock).toHaveBeenCalledWith(
    `/api/users/${invitee.id}/cancel-invite`,
    expect.objectContaining({ method: 'POST' }),
  );
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.textContent).not.toContain(invitee.email);
  expect(host.textContent).toContain('Invitation cancelled');
});
it('marks only the Cancel invitation confirm button as destructive', async () => {
  await render([invitee]);
  await click('Cancel invitation');
  const footer = host.querySelector('dialog footer')!;
  expect(button('Cancel invitation', footer).classList).toContain(buttonStyles.destructive);
  expect(button('Keep invitation', footer).classList).not.toContain(buttonStyles.destructive);
  await click('Keep invitation', footer);
  await click('Change role');
  expect(button('Save role', host.querySelector('dialog footer')!).classList).not.toContain(
    buttonStyles.destructive,
  );
});
it('says Cancelling… while the cancellation runs', async () => {
  await render([invitee]);
  await click('Cancel invitation');
  let finish!: (r: Response) => void;
  fetchMock.mockReturnValueOnce(new Promise((r) => (finish = r)));
  await click('Cancel invitation', host.querySelector('dialog footer')!);
  expect(button('Cancelling…', host.querySelector('dialog footer')!).disabled).toBe(true);
  await interact(() => finish(new Response(null, { status: 204 })));
  expect(host.querySelector('dialog')).toBeNull();
});
it('shows the reason when the invitation can no longer be cancelled', async () => {
  await render([invitee]);
  await click('Cancel invitation');
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: 'This person has already accepted their invitation.' }, { status: 409 }),
  );
  await click('Cancel invitation', host.querySelector('dialog footer')!);
  expect(host.querySelector('[role=alert]')?.textContent).toBe(
    'This person has already accepted their invitation.',
  );
  expect(host.querySelector('tbody')?.textContent).toContain(invitee.email);
});
it('reloads the list after a 409 so the accepted invitee shows as active', async () => {
  await render([invitee]);
  await click('Cancel invitation');
  fetchMock
    .mockResolvedValueOnce(
      Response.json(
        { error: 'This person has already accepted their invitation.' },
        { status: 409 },
      ),
    )
    .mockResolvedValueOnce(Response.json([{ ...invitee, status: 'active' }]));
  await click('Cancel invitation', host.querySelector('dialog footer')!);
  expect(fetchMock).toHaveBeenLastCalledWith('/api/users', expect.anything());
  const row = host.querySelector('tbody tr')!;
  expect(row.textContent).toContain('Active');
  expect(row.textContent).not.toContain('Invited');
  expect(button('Cancel invitation', row).disabled).toBe(true);
});

it('keeps the invite dialog and what was typed in it after a click on the backdrop', async () => {
  await render([]);
  await click('Invite user');
  inviteDetails();
  const dialog = host.querySelector('dialog')!;
  await interact(() => dialog.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(host.querySelector('dialog')).toBe(dialog);
  expect(host.querySelector<HTMLInputElement>('[name=email]')?.value).toBe(colleague.email);
});
