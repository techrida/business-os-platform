// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

const seen = vi.hoisted(() => ({
  uploads: [] as Array<Record<string, unknown>>,
  refresh: vi.fn(),
  replace: vi.fn(),
  params: new URLSearchParams(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: seen.refresh, replace: seen.replace }),
  usePathname: () => '/invoices',
  useSearchParams: () => seen.params,
}));
vi.mock('@/components/ui/toast', () => ({ toast: seen.toast }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => <span data-testid="avatar" /> }));
vi.mock('@/components/ui/image-upload', () => ({
  ImageUpload: (props: Record<string, unknown>) => {
    seen.uploads.push(props);
    return <div data-testid="image-upload" />;
  },
}));
// The security section has its own tests; here it only has to stay out of the way.
vi.mock('./profile-security', () => ({ ProfileSecurity: () => <div data-testid="security" /> }));

import type { MyProfile } from '@bos/contracts';

import { ProfileDialog } from './profile-dialog';

const USER_ID = '00000000-0000-4000-8000-000000000011';
const PICTURE = '00000000-0000-4000-8000-0000000000aa';
const PROFILE: MyProfile = {
  id: USER_ID,
  givenName: 'Penny',
  familyName: 'Pincher',
  displayName: 'Penny Pincher',
  avatarDocumentId: PICTURE,
  roles: ['customer_admin'],
  canEditName: true,
  picture: 'editable',
};

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<Response>>;
let fetchMock: FetchMock;
let profile: MyProfile;
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

function dialog(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!el) throw new Error('No dialog');
  return el;
}

function button(name: string, root: ParentNode = document): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

function input(label: string): HTMLInputElement {
  const labelEl = Array.from(document.querySelectorAll('label')).find(
    (l) => l.textContent?.trim() === label,
  );
  const el = labelEl ? document.getElementById(labelEl.htmlFor) : null;
  if (!(el instanceof HTMLInputElement)) throw new Error(`No input ${label}`);
  return el;
}

async function open(overrides: Partial<MyProfile> = {}, canSetPicture = true) {
  profile = { ...PROFILE, ...overrides };
  mounted = await mountForm(
    <ProfileDialog
      userId={USER_ID}
      name="Penny Pincher"
      imageDocumentId={PICTURE}
      canSetPicture={canSetPicture}
    >
      <span>Penny Pincher</span>
      <span>Customer admin</span>
    </ProfileDialog>,
  );
  await click(mounted.container.querySelector('button[aria-haspopup="dialog"]'));
  await settle();
}

beforeEach(() => {
  seen.uploads = [];
  seen.refresh.mockReset();
  seen.replace.mockReset();
  seen.params = new URLSearchParams();
  for (const fn of Object.values(seen.toast)) fn.mockReset();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/me/profile') return Promise.resolve(json(200, profile));
    if (url === '/api/me/profile/name' && init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as { givenName: string; familyName: string };
      profile = { ...profile, ...body, displayName: `${body.givenName} ${body.familyName}` };
      return Promise.resolve(json(200, profile));
    }
    return Promise.resolve(json(404, { error: { message: 'Not found' } }));
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('ProfileDialog header', () => {
  it('opens from the card and shows the name, the role labels and the security section', async () => {
    await open();
    expect(fetchMock).toHaveBeenCalledWith('/api/me/profile', expect.anything());
    const text = dialog().textContent ?? '';
    expect(text).toContain('Penny Pincher');
    expect(text).toContain('Customer admin');
    expect(dialog().querySelector('[data-testid="security"]')).not.toBeNull();
  });

  it('shows the AGPL source link inside the dialog', async () => {
    await open();
    const link = dialog().querySelector(
      'a[href="https://github.com/techrida/business-os-platform"]',
    );
    expect(link?.textContent).toBe('Source code (AGPL-3.0)');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('lets an editable picture change, through the shared upload', async () => {
    await open();
    expect(seen.uploads.at(-1)).toMatchObject({
      ownerType: 'user_avatar',
      ownerId: USER_ID,
      imageDocumentId: PICTURE,
      shape: 'circle',
      fit: 'cover',
    });
    expect(seen.uploads.at(-1)?.readOnly).toBeFalsy();
    expect(seen.uploads.at(-1)?.addOnly).toBeFalsy();
    expect(dialog().textContent).not.toContain('You can add a picture once.');
    (seen.uploads.at(-1)?.onChange as (id: string | null) => void)(null);
    await settle();
    expect(seen.refresh).toHaveBeenCalled();
  });

  it('shows a fixed picture with no way to change it', async () => {
    await open({ picture: 'fixed' });
    expect(seen.uploads.at(-1)?.readOnly).toBe(true);
  });

  it.each(['editable', 'add_once'] as const)(
    'offers no upload when the person may not set their picture (%s)',
    async (picture) => {
      await open({ picture }, false);
      expect(seen.uploads.at(-1)?.readOnly).toBe(true);
      expect(seen.uploads.at(-1)?.addOnly).toBeFalsy();
      expect(dialog().textContent).not.toContain('You can add a picture once.');
      const header = dialog().querySelector<HTMLElement>('section[aria-label="Picture and name"]');
      expect(header?.dataset.layout).toBe('beside');
    },
  );

  it('lets a person with no picture add one once, and says so', async () => {
    await open({ picture: 'add_once', avatarDocumentId: null });
    expect(seen.uploads.at(-1)).toMatchObject({ addOnly: true, imageDocumentId: null });
    expect(dialog().textContent).toContain(
      'You can add a picture once. It cannot be changed after that.',
    );
  });

  it.each([
    ['editable', 'stacked'],
    ['add_once', 'stacked'],
    ['fixed', 'beside'],
  ] as const)(
    'keeps a %s picture out of the name and role block, on its own row while it can change',
    async (picture, layout) => {
      await open({ picture, ...(picture === 'add_once' ? { avatarDocumentId: null } : {}) });
      const header = dialog().querySelector<HTMLElement>('section[aria-label="Picture and name"]');
      const upload = header?.querySelector('[data-testid="image-upload"]');
      const role = Array.from(header?.querySelectorAll('p') ?? []).find(
        (p) => p.textContent === 'Customer admin',
      );
      const identity = role?.parentElement;
      expect(upload).toBeTruthy();
      expect(identity?.textContent).toContain('Penny Pincher');
      // The upload box never sits inside, or between, the name and the role.
      expect(identity?.contains(upload ?? null)).toBe(false);
      // The picture comes first, then the name and role.
      expect(
        upload!.compareDocumentPosition(identity!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // An upload box is too wide to sit beside the name, so it takes its own row (profile-dialog.module.css).
      expect(header?.dataset.layout).toBe(layout);
    },
  );

  it('edits the name in place and saves both parts', async () => {
    await open();
    await click(button('Edit name'));
    expect(input('First name').value).toBe('Penny');
    expect(input('Last name').value).toBe('Pincher');
    await fill(input('First name'), 'Patty');
    await click(button('Save'));
    await settle();
    const put = fetchMock.mock.calls.find(([url]) => url === '/api/me/profile/name');
    expect(put?.[1]?.method).toBe('PUT');
    expect(JSON.parse(put?.[1]?.body as string)).toEqual({
      givenName: 'Patty',
      familyName: 'Pincher',
    });
    expect(seen.toast.success).toHaveBeenCalledWith('Name saved');
    expect(seen.refresh).toHaveBeenCalled();
    expect(() => input('First name')).toThrow();
    expect(dialog().textContent).toContain('Patty Pincher');
  });

  it('cancels an edit without saving', async () => {
    await open();
    await click(button('Edit name'));
    await fill(input('First name'), 'Patty');
    await click(button('Cancel'));
    expect(() => input('First name')).toThrow();
    expect(dialog().textContent).toContain('Penny Pincher');
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/me/profile/name')).toBe(false);
  });

  it('refuses an empty part in the field message line, before any request', async () => {
    await open();
    await click(button('Edit name'));
    await fill(input('Last name'), '   ');
    await click(button('Save'));
    expect(dialog().textContent).toContain('Enter your last name.');
    expect(input('Last name').getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/me/profile/name')).toBe(false);
  });

  it('refuses a name longer than the sign-in service can hold, before any request', async () => {
    await open();
    await click(button('Edit name'));
    await fill(input('First name'), 'A'.repeat(150));
    await fill(input('Last name'), 'B'.repeat(50));
    await click(button('Save'));
    expect(dialog().textContent).toContain(
      'First and last name together may be at most 199 characters.',
    );
    expect(input('Last name').getAttribute('aria-invalid')).toBe('true');
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/me/profile/name')).toBe(false);
  });

  it('shows a refusal from the server in a toast and keeps the edit open', async () => {
    await open();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        json(403, {
          error: {
            code: 'profile_locked',
            message: 'Your organisation does not let people change their name or picture.',
          },
        }),
      ),
    );
    await click(button('Edit name'));
    await click(button('Save'));
    await settle();
    expect(seen.toast.error).toHaveBeenCalledWith(
      'Your organisation does not let people change their name or picture.',
    );
    expect(input('First name')).toBeTruthy();
  });

  it('shows the name as plain text when it cannot be changed', async () => {
    await open({ canEditName: false });
    expect(() => button('Edit name')).toThrow();
    expect(dialog().textContent).toContain('Penny Pincher');
  });

  it('says so, with a retry, when the profile cannot be read', async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(json(502, { error: { message: 'The server is not answering.' } })),
    );
    await open();
    expect(dialog().textContent).toContain('Your profile could not be loaded.');
    await click(button('Try again'));
    await settle();
    expect(dialog().textContent).toContain('Customer admin');
  });
});

describe('role', () => {
  it.each([
    [['customer_admin'], 'Customer admin'],
    [['customer_user'], 'Customer user'],
    [['vendor_user'], 'Vendor user'],
  ])('shows %j as %s, read-only', async (roles, label) => {
    await open({ roles });
    const header = dialog().querySelector('section[aria-label="Picture and name"]');
    const role = Array.from(header?.querySelectorAll('p') ?? []).find(
      (p) => p.textContent === label,
    );
    expect(role).toBeDefined();
    expect(header?.querySelector('select, [role="combobox"]')).toBeNull();
  });
});

describe('coming back from a fresh sign-in', () => {
  it('opens by itself when the page carries profile=security, and drops that from the address', async () => {
    seen.params = new URLSearchParams('profile=security&tab=open');
    profile = PROFILE;
    mounted = await mountForm(
      <ProfileDialog userId={USER_ID} name="Penny Pincher" imageDocumentId={PICTURE} canSetPicture>
        <span>Penny Pincher</span>
      </ProfileDialog>,
    );
    await settle();
    expect(dialog().textContent).toContain('Your profile');
    expect(dialog().querySelector('[data-testid="security"]')).not.toBeNull();
    expect(seen.replace).toHaveBeenCalledWith('/invoices?tab=open', { scroll: false });
  });

  it('stays closed and leaves the address alone otherwise', async () => {
    seen.params = new URLSearchParams('tab=open');
    mounted = await mountForm(
      <ProfileDialog userId={USER_ID} name="Penny Pincher" imageDocumentId={PICTURE} canSetPicture>
        <span>Penny Pincher</span>
      </ProfileDialog>,
    );
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(seen.replace).not.toHaveBeenCalled();
  });
});
