// Privacy matrix for the payroll-input register (P7 H23, M1): "Payroll-input register" row of "Who sees what":
// HR, Finance and the Founder see it; nobody else. Real Postgres, migrations and the real register service; the
// caller returns the matrix principal and the probe checks the route permission with can() as the controller does.
// Run: pnpm --filter @bos/api exec vitest run src/modules/payroll-inputs/payroll-inputs.privacy.integration.test.ts
import 'reflect-metadata';

import type { Permission } from '@bos/contracts';
import { createStaffUser } from '@bos/db';
import { HttpException } from '@nestjs/common';
import { afterAll, beforeAll, vi } from 'vitest';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/can';
import {
  definePrivacyRows,
  PRIVACY_VIEWER_ROLES,
  PRIVACY_VIEWERS,
  runPrivacyMatrix,
  type PrivacyOutcome,
  type PrivacyViewer,
  type PrivacyWorld,
} from '../../test/people-privacy-matrix';
import { buildPayrollWorld, type PayrollWorld } from './payroll-inputs.test-support';
import { PayrollRegistersService } from './registers.service';
import type { PayrollInputsCaller } from './payroll-inputs.caller';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

interface PayrollPrivacyWorld extends PrivacyWorld {
  world: PayrollWorld;
  registerId: string;
}

let w: PayrollWorld | undefined;
let privacyWorld: PayrollPrivacyWorld | undefined;

beforeAll(async () => {
  const world = await buildPayrollWorld();
  w = world;
  world.as('UH');
  const register = await world.registers.build({ periodId: world.P.id });
  const userIds = {} as Record<PrivacyViewer, string>;
  for (const viewer of PRIVACY_VIEWERS) {
    const { userId } = await createStaffUser(world.ownerPool, {
      ...world.scope,
      idpOrgId: world.idpOrgId,
      roleKeys: [PRIVACY_VIEWER_ROLES[viewer]],
    });
    userIds[viewer] = userId;
  }
  privacyWorld = { scope: world.scope, userIds, world, registerId: register.id };
});

afterAll(async () => {
  await w?.close();
});

function callerFor(world: PayrollWorld, principal: Principal): PayrollInputsCaller {
  return {
    current: () => ({
      scope: world.scope,
      actor: { kind: 'user' as const, id: principal.userId, correlationId: 'privacy-matrix' },
      principal,
    }),
  } as unknown as PayrollInputsCaller;
}

async function probe(
  pw: PayrollPrivacyWorld,
  _viewer: PrivacyViewer,
  principal: Principal,
): Promise<PrivacyOutcome> {
  if (!can(principal, 'payroll_input.read').allowed) return 'hidden';
  const service = new PayrollRegistersService(
    pw.world.db,
    callerFor(pw.world, principal),
    pw.world.periods as never,
    {} as never,
    pw.world.builder,
    pw.world.audit,
    pw.world.notify,
    pw.world.usersDirectory,
  );
  try {
    await service.detail(pw.registerId);
    return 'sees';
  } catch (error) {
    if (error instanceof HttpException) {
      const status = error.getStatus();
      if (status === 403 || status === 404) return 'hidden';
    }
    throw error;
  }
}

const ROWS = definePrivacyRows<PayrollPrivacyWorld>([
  {
    data: 'Payroll-input register',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    probe,
  },
]);

runPrivacyMatrix(
  'payroll inputs',
  () => {
    if (privacyWorld === undefined) throw new Error('The payroll privacy world was not built.');
    return privacyWorld;
  },
  ROWS,
);

void (null as unknown as Permission);
