import { z } from 'zod';

import type { DomainEventDefinition } from './registry.js';

/** Platform's domain events. Only Platform units edit this file. */
export const PLATFORM_DOMAIN_EVENTS: readonly DomainEventDefinition[] = [
  {
    type: 'approval.decided',
    version: 1,
    owner: 'platform',
    entityType: 'approval_request',
    description: 'An approval request was approved, returned or rejected.',
    payload: z.strictObject({
      requestId: z.guid(),
      documentType: z.string(),
      documentId: z.guid(),
      outcome: z.enum(['approved', 'returned', 'rejected']),
    }),
    webhook: true,
  },
];
