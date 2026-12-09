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
  {
    type: 'webhook.test',
    version: 1,
    owner: 'platform',
    entityType: 'webhook_subscription',
    description: 'A test delivery an administrator sent to one webhook. Never stored.',
    payload: z.strictObject({ message: z.literal('Test delivery from Business OS') }),
    webhook: false,
  },
];
