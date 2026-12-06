// The performance rows of the People privacy matrix (H24 -> H05 hand-off, plan/.work/fixup/CROSS-ASKS.md): review
// templates and cycles are managed with performance.manage, which only HR and the Founder hold. A grant-level probe:
// performance.privacy.integration.test.ts (H24 V1) proves the routes list nothing without the grant.
// Run: pnpm --filter @bos/api exec vitest run src/modules/performance/performance.privacy-matrix.test.ts
import { can } from '../../platform/authz/can';
import {
  definePrivacyRows,
  PRIVACY_VIEWERS,
  runPrivacyMatrix,
  type PrivacyViewer,
  type PrivacyWorld,
} from '../../test/people-privacy-matrix';

// No database: the probe reads the principal's grants only.
const WORLD: PrivacyWorld = {
  scope: {
    tenantId: '00000000-0000-4000-8000-000000000001',
    organizationId: '00000000-0000-4000-8000-000000000002',
  },
  userIds: Object.fromEntries(
    PRIVACY_VIEWERS.map((v, i) => [
      v,
      `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
    ]),
  ) as Record<PrivacyViewer, string>,
};

const ROWS = definePrivacyRows<PrivacyWorld>([
  {
    data: 'Performance templates and cycles (performance.manage)',
    expect: {
      self: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe: (_w, _viewer, principal) =>
      Promise.resolve(can(principal, 'performance.manage').allowed ? 'sees' : 'hidden'),
  },
]);

runPrivacyMatrix('performance', () => WORLD, ROWS);
