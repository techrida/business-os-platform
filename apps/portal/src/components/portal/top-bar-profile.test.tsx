import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
// The dialog has its own tests; here only what the top bar hands it matters.
const handed = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/components/profile/profile-dialog', () => ({
  ProfileDialog: ({ children, ...props }: Record<string, unknown> & { children: ReactNode }) => {
    handed.push(props);
    return <button type="button">{children}</button>;
  },
}));

import { TopBar } from './top-bar';

const USER_ID = '00000000-0000-4000-8000-000000000011';

describe('TopBar account button', () => {
  it.each([true, false])('hands the profile dialog the picture grant (%s)', (canSetPicture) => {
    renderToStaticMarkup(
      <TopBar
        account={{ id: USER_ID, name: 'Penny Pincher', imageDocumentId: null, canSetPicture }}
      />,
    );
    expect(handed.at(-1)).toMatchObject({ userId: USER_ID, canSetPicture });
  });
});
