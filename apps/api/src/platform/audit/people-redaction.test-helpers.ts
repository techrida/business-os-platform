import {
  type AuditEventDto,
  AuditEventDtoSchema,
  type Permission,
  type Scope,
} from '@bos/contracts';

import type { Principal } from '../authz/principal';

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function staff(
  granted: readonly Permission[],
  scope: Scope = 'all',
  over: Partial<Principal> = {},
): Principal {
  return {
    userId: id(3),
    zitadelUserId: 'z-me',
    tenantId: id(1),
    organizationId: id(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((permission) => [permission, scope])),
    ...over,
  };
}

let seq = 0;

export interface EventOptions {
  action?: string;
  entityId?: string;
  canonical?: { before: string | null; after: string | null; meta: string | null };
}

/** An event as AuditService.list returns it, with canonical text the way Postgres prints the jsonb. */
export function event(
  entityType: string,
  before: unknown = null,
  after?: unknown,
  optionsOrAction: EventOptions | string = {},
): AuditEventDto {
  seq += 1;
  const options: EventOptions =
    typeof optionsOrAction === 'string' ? { action: optionsOrAction } : optionsOrAction;
  const resolvedAfter = after === undefined ? { id: id(100 + seq) } : after;
  const text = (value: unknown) => (value === null ? null : JSON.stringify(value));
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: id(1),
    organizationId: id(2),
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: id(3),
    actorDisplayName: 'Asha',
    action: options.action ?? `${entityType}.${before === null ? 'insert' : 'update'}`,
    entityType,
    entityId: options.entityId ?? id(100 + seq),
    before,
    after: resolvedAfter,
    meta: null,
    canonical: options.canonical ?? {
      before: text(before),
      after: text(resolvedAfter),
      meta: null,
    },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}
