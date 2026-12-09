import 'server-only';

import { redirect } from 'next/navigation';

import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

/** The page and every Server Action independently enforce the live warehouse permission. */
export async function requireWarehouseAccess(returnTo: string) {
  const session = await requireStaffSession(returnTo);
  const can = await getPermissionCheck(session);
  if (!can('inventory.warehouse.manage')) redirect('/inventory/items');
  return session;
}
