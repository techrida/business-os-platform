// Commercial lane: customer and vendor portal to-do sources. Only Commercial units edit this file.
import { listPortalContracts } from '../api.contracts';

import type { PortalTodoSource } from './types';

async function contractsToSign(session: Parameters<PortalTodoSource['load']>[0]) {
  try {
    const { items } = await listPortalContracts(session, { page: 1, limit: 100 });
    return items
      .filter((item) => item.state === 'awaiting_signature')
      .map((item) => ({
        id: item.id,
        title: 'Contract ' + item.number + ' is waiting for your signature',
        href: '/contracts/' + item.id + '/sign',
        action: 'Sign contract',
        dueOn: null,
      }));
  } catch {
    return [];
  }
}

export const COMMERCIAL_PORTAL_TODOS: readonly PortalTodoSource[] = [
  {
    id: 'commercial.contracts-to-sign',
    audience: 'customer',
    adminOnly: true,
    load: contractsToSign,
  },
];
