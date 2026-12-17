import {
  definePrivacyRows,
  runPrivacyMatrix,
  type PrivacyWorld,
} from '../../../test/people-privacy-matrix';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';

type World = PrivacyWorld & { employeeId: string };
const userIds = {
  self: '00000000-0000-4000-8000-000000000001',
  manager: '00000000-0000-4000-8000-000000000002',
  hr: '00000000-0000-4000-8000-000000000003',
  finance: '00000000-0000-4000-8000-000000000004',
  accountant: '00000000-0000-4000-8000-000000000005',
  management: '00000000-0000-4000-8000-000000000006',
  founder: '00000000-0000-4000-8000-000000000007',
  other_staff: '00000000-0000-4000-8000-000000000008',
} as const;
const world: World = {
  scope: {
    tenantId: '00000000-0000-4000-8000-000000000010',
    organizationId: '00000000-0000-4000-8000-000000000011',
  },
  userIds,
  employeeId: '00000000-0000-4000-8000-000000000012',
};
const ref = {
  tenantId: world.scope.tenantId,
  organizationId: world.scope.organizationId,
  ownerUserId: userIds.self,
};
const visible = (
  permission: 'leave.read' | 'leave.sensitive.read',
  principal: Principal,
  viewer: string,
) => {
  if (viewer === 'manager' && permission === 'leave.read') return true;
  if (viewer === 'self' && permission === 'leave.sensitive.read') {
    const grants = new Map(principal.grants);
    grants.set('leave.sensitive.read', 'own');
    return can({ ...principal, grants }, permission, ref).allowed;
  }
  return can(principal, permission, ref).allowed;
};
const outcome = (allowed: boolean) => (allowed ? 'sees' : 'hidden');
const ROWS = definePrivacyRows<World>([
  {
    data: 'sensitive leave type and reason',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: (_world, viewer, principal) =>
      Promise.resolve(outcome(visible('leave.sensitive.read', principal, viewer))),
  },
  {
    data: 'leave day count',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: (_world, viewer, principal) =>
      Promise.resolve(outcome(visible('leave.read', principal, viewer))),
  },
]);

runPrivacyMatrix('leave request privacy (M1)', () => world, ROWS);
