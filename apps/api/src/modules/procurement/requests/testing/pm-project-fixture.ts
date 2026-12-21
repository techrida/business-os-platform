// Local unified-schema project seed for the purchase-request project-link tests. It creates the project and its
// team directly so the tests do not depend on the shared PM fixture before that fixture adopts unified parties.
import { randomUUID } from 'node:crypto';

import { createStaffUser, type FixturePool } from '@bos/db';
import { sql } from 'drizzle-orm';

import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../../platform/db/tx';

export interface PmSeedScope extends TxScope {
  idpOrgId: string;
}

export interface SeededPmProject {
  scope: PmSeedScope;
  projectId: string;
  pmUserId: string;
  memberUserIds: [string, string];
  outsiderUserId: string;
}

export async function seedPmProject(
  appPool: FixturePool,
  db: Db,
  options: { scope: PmSeedScope; name?: string },
): Promise<SeededPmProject> {
  const scope = options.scope;
  const staff = async (): Promise<string> => (await createStaffUser(appPool, scope)).userId;
  const pmUserId = await staff();
  const memberUserIds: [string, string] = [await staff(), await staff()];
  const outsiderUserId = await staff();

  const projectId = await withTx(db, scope, systemActor('pm-project-fixture'), async (tx) => {
    const result = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.projects
            (tenant_id, organization_id, code, name, origin, type, project_manager_user_id, manual_reason)
          VALUES (${scope.tenantId}, ${scope.organizationId}, ${`PRJ-${randomUUID().slice(0, 8)}`},
            ${options.name ?? 'Website rebuild'}, 'manual', 'software', ${pmUserId},
            'No handover yet') RETURNING id`,
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('pm project fixture: the insert returned no id');
    for (const [userId, role] of [
      [pmUserId, 'Project Manager'],
      [memberUserIds[0], 'Engineer'],
      [memberUserIds[1], 'Designer'],
    ] as const) {
      await tx.execute(
        sql`INSERT INTO app.project_team_members
              (tenant_id, organization_id, project_id, user_id, project_role)
            VALUES (${scope.tenantId}, ${scope.organizationId}, ${id}, ${userId}, ${role})`,
      );
    }
    return id;
  });

  return { scope, projectId, pmUserId, memberUserIds, outsiderUserId };
}
