import { randomUUID } from 'node:crypto';

import { glAccounts, journalLines, journals, postingEvents, scoped } from '@bos/db';

import type { AuditService } from '../../../../platform/audit/audit.service';
import { withTx, type TxScope } from '../../../../platform/db/tx';
import type { LoaderHarness, World } from '../../loaders/test/harness';

export type GlReportFixtureLine = {
  code: string;
  debit: string;
  credit: string;
  projectId?: string;
};

export type GlReportAuditEvent = {
  action: string;
  entityType: string;
  entityId: string;
  meta?: unknown;
};

export function createAuditRecorder() {
  const auditEvents: GlReportAuditEvent[] = [];
  const audit = {
    record: (_tx: unknown, entry: GlReportAuditEvent) => {
      auditEvents.push(entry);
      return Promise.resolve(undefined);
    },
  } as unknown as AuditService;
  return { audit, auditEvents };
}

export function createGlReportHelpers(
  getHarness: () => LoaderHarness,
  label = 'gl_report_fixture',
) {
  async function journal(
    world: World,
    accountingDate: string,
    lines: readonly GlReportFixtureLine[],
    generation = 1,
  ): Promise<void> {
    const harness = getHarness();
    await withTx(harness.db, world.scope, world.user, async (tx) => {
      const accounts = await tx
        .select({ id: glAccounts.id, code: glAccounts.code })
        .from(glAccounts)
        .where(scoped(world.scope).where(glAccounts));
      const accountByCode = new Map(accounts.map(({ id, code }) => [code, id]));
      const sourceId = randomUUID();
      const [event] = await tx
        .insert(postingEvents)
        .values({
          ...world.scope,
          sourceType: label,
          sourceId,
          event: label,
          createdBy: world.user.id,
          schemaVersion: 2,
          accountingDate,
        })
        .returning({ id: postingEvents.id });
      if (!event) throw new Error(`${label} event was not created`);
      const totalNpr = lines.reduce((total, line) => total + Number(line.debit), 0).toFixed(2);
      const [header] = await tx
        .insert(journals)
        .values({
          ...world.scope,
          generation,
          postingEventId: event.id,
          revision: 1,
          accountingDate,
          documentDate: accountingDate,
          journalType: 'system',
          sourceType: label,
          sourceId,
          totalNpr,
          postedBy: world.user.id,
        })
        .returning({ id: journals.id });
      if (!header) throw new Error(`${label} journal was not created`);
      await tx.insert(journalLines).values(
        lines.map((line, index) => {
          const glAccountId = accountByCode.get(line.code);
          if (!glAccountId) throw new Error(`${label} account ${line.code} is missing`);
          return {
            ...world.scope,
            journalId: header.id,
            lineNo: index + 1,
            glAccountId,
            debitNpr: line.debit,
            creditNpr: line.credit,
            currency: 'NPR',
            amount: line.debit === '0.00' ? line.credit : line.debit,
            fxRate: '1.000000',
            accountingDate,
            generation,
            ...(line.projectId === undefined ? {} : { projectId: line.projectId }),
          };
        }),
      );
    });
  }

  async function createSiblingEntity(world: World, codePrefix = 'GLR'): Promise<World> {
    const harness = getHarness();
    const organizationId = randomUUID();
    const code = `${codePrefix}-${randomUUID().slice(0, 8)}`;
    const client = await harness.ownerPool.connect();
    try {
      await client.query('BEGIN');
      const context = {
        'bos.actor_kind': 'system',
        'bos.actor_id': `system:${label}-sibling`,
        'bos.correlation_id': `${label}-sibling:${randomUUID()}`,
        'bos.ip': '',
        'bos.user_agent': '',
        'bos.tenant_id': world.scope.tenantId,
        'bos.organization_id': organizationId,
      };
      for (const [key, value] of Object.entries(context)) {
        await client.query('SELECT set_config($1, $2, true)', [key, value]);
      }
      await client.query(
        `INSERT INTO app.organizations
           (id, tenant_id, organization_id, code, name, legal_name, is_default)
         VALUES ($1, $2, $1, $3, $4, $4, false)`,
        [organizationId, world.scope.tenantId, code, `${codePrefix} scope B`],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return {
      ...world,
      scope: { tenantId: world.scope.tenantId, organizationId } satisfies TxScope,
    };
  }

  return { journal, createSiblingEntity };
}
