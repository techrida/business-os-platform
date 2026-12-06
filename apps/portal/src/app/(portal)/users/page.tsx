import { redirect } from 'next/navigation';

import { ApiError, getMe } from '@/lib/api';
import { listPortalCompanyUsers } from '@/lib/api-projects';
import { getPortalDisplay } from '@/lib/portal-display';
import { portalGrantCheck } from '@/lib/portal-grants';
import { getSession } from '@/lib/session';

import { UsersAdmin } from './_components/users-admin';

export const dynamic = 'force-dynamic';
const LOGIN = '/auth/login?returnTo=%2Fusers';

export default async function UsersPage() {
  const session = await getSession();
  if (!session) redirect(LOGIN);
  if (session.orgKind !== 'customer') redirect('/no-access');
  const check = await portalGrantCheck(session);
  // The role, because every user action still checks it, and the live grant whenever /v1/me sends one.
  const mayManage =
    session.roles.includes('customer_admin') && (check === null || check('portal.users.manage'));
  if (!mayManage) redirect('/no-access');

  const [users, display, me] = await Promise.all([
    listPortalCompanyUsers(session),
    getPortalDisplay(session),
    getMe(session).catch(() => null),
  ]).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) redirect(LOGIN);
    if (error instanceof ApiError && error.status === 403) redirect('/no-access');
    throw error;
  });

  return <UsersAdmin initialUsers={users} display={display} currentUserId={me?.id ?? null} />;
}
