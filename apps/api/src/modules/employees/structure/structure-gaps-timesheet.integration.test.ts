// Integration test of the timesheet_route_edited gap (P7 unit H08, tests G1 to G3): StructureReadService.gaps on a real
// Postgres. The route is "edited" when stage 1 of the entity's current published timesheet_entry version is not the
// reporting line (fact_user on lineManagerUserId). Faked: the caller. Run:
//   pnpm --filter @bos/api exec vitest run src/modules/employees/structure/structure-gaps-timesheet.integration.test.ts
import 'reflect-metadata';

import type { PeopleGapDto, WorkflowSpec } from '@bos/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
} from '../../access-settings/access-catalogue';
import {
  buildServices,
  closeStructureWorld,
  createStructureWorld,
  exec,
  fakeCaller,
  HR_GRANTS,
  type StructureWorld,
} from './test/harness';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let w: StructureWorld;
let empty: StructureWorld;

beforeAll(async () => {
  w = await createStructureWorld(drizzle);
  empty = await createStructureWorld(drizzle);
});

afterAll(async () => {
  await closeStructureWorld(w);
  await closeStructureWorld(empty);
});

const routeGaps = async (world: StructureWorld): Promise<PeopleGapDto[]> => {
  const { gaps } = await buildServices(world, fakeCaller(world, HR_GRANTS)).read.gaps();
  return gaps.filter((g) => g.kind === 'timesheet_route_edited');
};

/** Publishes `spec` as the entity's next timesheet_entry version and makes it current. */
async function publish(world: StructureWorld, spec: WorkflowSpec): Promise<void> {
  const { tenantId: t, organizationId: o } = world.scope;
  await exec(
    world,
    sql`INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
        VALUES (${t}, ${o}, 'timesheet_entry', 'Timesheet entry', 'timesheet_entry')
        ON CONFLICT DO NOTHING`,
  );
  await exec(
    world,
    sql`WITH d AS (
          SELECT id FROM app.workflow_definitions
           WHERE tenant_id = ${t} AND organization_id = ${o} AND key = 'timesheet_entry'
        ), v AS (
          INSERT INTO app.workflow_versions
            (tenant_id, organization_id, definition_id, version, status, spec, published_at)
          SELECT ${t}, ${o}, d.id,
                 coalesce((SELECT max(version) FROM app.workflow_versions WHERE definition_id = d.id), 0) + 1,
                 'published', ${JSON.stringify(spec)}::jsonb, now()
            FROM d
          RETURNING id, definition_id
        )
        UPDATE app.workflow_definitions SET current_version_id = v.id FROM v WHERE workflow_definitions.id = v.definition_id`,
  );
}

describe('timesheet_route_edited gap', () => {
  it('G1 an edited timesheet route shows one gap with no employee', async () => {
    await publish(w, TIMESHEET_ENTRY_WORKFLOW_SPEC);
    expect(await routeGaps(w)).toEqual([
      {
        kind: 'timesheet_route_edited',
        employee: null,
        detail: 'The timesheet route was edited by hand',
      },
    ]);
  });

  it('G2 the reporting-line route shows no gap, also after a reason edit', async () => {
    await publish(w, TIMESHEET_ENTRY_WORKFLOW_SPEC_V2);
    expect(await routeGaps(w)).toEqual([]);
    await publish(w, {
      ...TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
      steps: [
        { ...TIMESHEET_ENTRY_WORKFLOW_SPEC_V2.steps[0]!, reason: 'Our own wording' },
        TIMESHEET_ENTRY_WORKFLOW_SPEC_V2.steps[1]!,
      ],
    });
    expect(await routeGaps(w)).toEqual([]);
  });

  it('G3 no timesheet workflow, no gap', async () => {
    expect(await routeGaps(empty)).toEqual([]);
  });
});
