import { redirect } from 'next/navigation';

import { ApiError } from '@/lib/api';
import { getPortalKyb } from '@/lib/api-kyb';
import { getPortalDisplay } from '@/lib/portal-display';
import { portalGrantCheck } from '@/lib/portal-grants';
import { getSession } from '@/lib/session';

import { KybView } from './_components/kyb-view';

export const dynamic = 'force-dynamic';

const LOGIN = '/auth/login?returnTo=%2Fkyb';

export default async function KybPage() {
  const session = await getSession();
  if (!session) redirect(LOGIN);
  if (session.orgKind !== 'customer') redirect('/no-access');
  const check = await portalGrantCheck(session);
  const mayManage =
    session.roles.includes('customer_admin') && (check === null || check('portal.users.manage'));
  if (!mayManage) redirect('/no-access');

  const display = getPortalDisplay(session);
  let view;
  try {
    view = await getPortalKyb(session);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) redirect(LOGIN);
    if (err instanceof ApiError && err.status === 403) redirect('/no-access');
    throw err;
  }

  return <KybView initialView={view} display={await display} />;
}
