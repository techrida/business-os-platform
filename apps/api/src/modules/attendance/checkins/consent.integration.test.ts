// P7 H18 consent integration tests: settings, RLS, employee linkage and the real service on Postgres.
import 'reflect-metadata';

import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { consentTextSha256 } from './checkins.rules';
import { checkinsWorld, type CheckinsWorld } from './test/checkins-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let world: CheckinsWorld;

beforeAll(async () => {
  world = await checkinsWorld();
});

beforeEach(async () => {
  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', 'Terms v1');
});

afterAll(async () => {
  await world?.close();
});

async function expectConflict(run: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await run();
    throw new Error(`expected 409 ${code}`);
  } catch (error) {
    const e = error as { getStatus?: () => number; getResponse?: () => { code?: string } };
    expect(e.getStatus?.()).toBe(409);
    expect(e.getResponse?.().code).toBe(code);
  }
}

it('N1 consent state follows the text setting and the employee', async () => {
  const self = world.principalOf('sales', world.users.self);
  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', '');
  await expect(world.asCaller(self, () => world.consent.state())).resolves.toMatchObject({
    enabled: false,
    consentVersion: null,
    accepted: false,
  });

  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', 'Terms v1');
  await expect(world.asCaller(self, () => world.consent.state())).resolves.toMatchObject({
    enabled: true,
    consentVersion: 4,
    text: 'Terms v1',
    textSha256: consentTextSha256('Terms v1'),
    accepted: false,
    acceptedAt: null,
  });
});

it('N2 accept checks version and hash, is repeatable, and a new text asks again', async () => {
  const self = world.principalOf('sales', world.users.self);
  const initial = await world.asCaller(self, () => world.consent.state());
  const version = initial.consentVersion!;
  const wrongHash = { consentVersion: 1, textSha256: '0'.repeat(64) };
  await expectConflict(
    () =>
      world.asCaller(self, () => world.consent.accept({ ...wrongHash, consentVersion: version })),
    'consent_text_changed',
  );

  const accepted = await world.asCaller(self, () =>
    world.consent.accept({ consentVersion: version, textSha256: consentTextSha256('Terms v1') }),
  );
  expect(accepted).toMatchObject({ enabled: true, accepted: true, consentVersion: version });
  const repeated = await world.asCaller(self, () =>
    world.consent.accept({ consentVersion: version, textSha256: consentTextSha256('Terms v1') }),
  );
  expect(repeated.acceptedAt).toBe(accepted.acceptedAt);

  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', 'Terms v2');
  const currentV2 = await world.asCaller(self, () => world.consent.state());
  await expect(world.asCaller(self, () => world.consent.state())).resolves.toMatchObject({
    consentVersion: currentV2.consentVersion,
    accepted: false,
  });
  await expectConflict(
    () =>
      world.asCaller(self, () =>
        world.consent.accept({
          consentVersion: version,
          textSha256: consentTextSha256('Terms v1'),
        }),
      ),
    'consent_text_changed',
  );
  const acceptedV2 = await world.asCaller(self, () =>
    world.consent.accept({
      consentVersion: currentV2.consentVersion!,
      textSha256: consentTextSha256('Terms v2'),
    }),
  );
  expect(acceptedV2).toMatchObject({ accepted: true, consentVersion: currentV2.consentVersion });

  const { rows } = await world.ownerPool.query<{
    consent_version: number;
    withdrawn_at: Date | null;
  }>(
    `SELECT consent_version, withdrawn_at FROM app.attendance_consents
      WHERE tenant_id = $1 AND organization_id = $2 AND employee_id = $3 ORDER BY consent_version`,
    [world.scopeA1.tenantId, world.scopeA1.organizationId, world.employees.e1],
  );
  expect(rows).toHaveLength(2);
  expect(rows[0]?.withdrawn_at).not.toBeNull();
  expect(rows[1]?.withdrawn_at).toBeNull();
});

it('N3 withdraw ends the live consent; no text or no employee refuses', async () => {
  const self = world.principalOf('sales', world.users.self);
  const state = await world.asCaller(self, () => world.consent.state());
  await world.asCaller(self, () =>
    world.consent.accept({
      consentVersion: state.consentVersion!,
      textSha256: consentTextSha256('Terms v1'),
    }),
  );
  const withdrawn = await world.asCaller(self, () => world.consent.withdraw());
  expect(withdrawn.accepted).toBe(false);
  expect(await world.asCaller(self, () => world.consent.withdraw())).toMatchObject({
    accepted: false,
  });

  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', '');
  await expectConflict(
    () =>
      world.asCaller(self, () =>
        world.consent.accept({
          consentVersion: state.consentVersion!,
          textSha256: consentTextSha256('Terms v1'),
        }),
      ),
    'checkin_disabled',
  );
  const noEmployee = world.principalOf('sales', world.users.noEmployee);
  await expect(world.asCaller(noEmployee, () => world.consent.state())).resolves.toMatchObject({
    enabled: false,
    accepted: false,
  });
  await expectConflict(
    () =>
      world.asCaller(noEmployee, () =>
        world.consent.accept({
          consentVersion: state.consentVersion!,
          textSha256: consentTextSha256('Terms v1'),
        }),
      ),
    'checkin_disabled',
  );

  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', 'Terms v1');
  const reenabled = await world.asCaller(noEmployee, () => world.consent.state());
  await expectConflict(
    () =>
      world.asCaller(noEmployee, () =>
        world.consent.accept({
          consentVersion: reenabled.consentVersion!,
          textSha256: consentTextSha256('Terms v1'),
        }),
      ),
    'no_employee_record',
  );
});

it('N4 consent reads and withdrawals stay within the caller entity', async () => {
  await world.reset(world.scopeA1);
  await world.reset(world.scopeA2);
  await world.setSetting(world.scopeA1, 'people.attendance.consent_text', 'Terms v1');
  await world.setSetting(world.scopeA2, 'people.attendance.consent_text', 'Terms v1');
  const self = world.principalOf('sales', world.users.self);
  const a2 = world.principalOf('sales', world.users.a2);

  const a1Initial = await world.asCaller(self, () => world.consent.state());
  await world.asCaller(self, () =>
    world.consent.accept({
      consentVersion: a1Initial.consentVersion!,
      textSha256: consentTextSha256('Terms v1'),
    }),
  );
  await expect(world.asCaller(a2, () => world.consent.state())).resolves.toMatchObject({
    accepted: false,
  });

  const a2Initial = await world.asCaller(a2, () => world.consent.state());
  await world.asCaller(a2, () =>
    world.consent.accept({
      consentVersion: a2Initial.consentVersion!,
      textSha256: consentTextSha256('Terms v1'),
    }),
  );
  await world.asCaller(a2, () => world.consent.withdraw());
  await expect(world.asCaller(self, () => world.consent.state())).resolves.toMatchObject({
    accepted: true,
  });
  await expect(world.asCaller(a2, () => world.consent.state())).resolves.toMatchObject({
    accepted: false,
  });

  const a2AfterWithdrawal = await world.asCaller(a2, () => world.consent.state());
  await world.asCaller(a2, () =>
    world.consent.accept({
      consentVersion: a2AfterWithdrawal.consentVersion!,
      textSha256: consentTextSha256('Terms v1'),
    }),
  );
  await world.asCaller(self, () => world.consent.withdraw());
  await expect(world.asCaller(self, () => world.consent.state())).resolves.toMatchObject({
    accepted: false,
  });
  await expect(world.asCaller(a2, () => world.consent.state())).resolves.toMatchObject({
    accepted: true,
  });
});
