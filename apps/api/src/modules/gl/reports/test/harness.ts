import { randomUUID } from 'node:crypto';

import { PERMISSIONS, type ReportLayoutKind } from '@bos/contracts';
import { glAccounts, journalLines, journals, postingEvents, scoped } from '@bos/db';
import { Dec, moneyToString, parseMoney } from '@bos/money-rules';
import { vi } from 'vitest';

import type { AuditService } from '../../../../platform/audit/audit.service';
import type { Db } from '../../../../platform/db/db.module';
import { withTx, type TxScope } from '../../../../platform/db/tx';
import { ExampleConfigRegistry } from '../../engine/example-config.registry';
import type { LoaderHarness, World } from '../../loaders/test/harness';
import { reportLayoutsExampleSource, ReportLayoutsService } from '../report-layouts.service';
import { StatementsService } from '../statements.service';

export type GlReportFixtureLine = {
  code: string;
  debit: string;
  credit: string;
  projectId?: string;
};

export type ReportFixtureLine = GlReportFixtureLine;

export type GlReportAuditEvent = {
  action: string;
  entityType: string;
  entityId: string;
  meta?: unknown;
};

export interface StatementFixture {
  world: World;
  statements: StatementsService;
  layouts: ReportLayoutsService;
  examples: ExampleConfigRegistry;
  accountIds: ReadonlyMap<string, string>;
  poster: { unpostedCount: () => Promise<number> };
}

export function createAuditRecorder() {
  const auditEvents: GlReportAuditEvent[] = [];
  const audit = {
    record: vi.fn((_tx: unknown, entry: GlReportAuditEvent) => {
      auditEvents.push(entry);
      return Promise.resolve(undefined);
    }),
  } as unknown as AuditService;
  return { audit, auditEvents };
}

export function createReportCaller(
  getCurrent: () => World,
  options: { allPermissions?: boolean } = {},
) {
  const principal = {
    ...(options.allPermissions ? { status: 'active' as const } : {}),
    get grants() {
      return options.allPermissions
        ? new Map(PERMISSIONS.map((permission) => [permission, {}]))
        : new Map();
    },
  };
  const caller = {
    current: () => {
      const world = getCurrent();
      return { scope: world.scope, actor: world.user, principal };
    },
  };
  return { caller, ...createAuditRecorder() };
}

const BASE_REPORT_CHART = [
  { code: '1000', name: 'Cash', type: 'asset', normalSide: 'debit', cashFlowTag: 'cash' },
  {
    code: '1500',
    name: 'Equipment',
    type: 'asset',
    normalSide: 'debit',
    cashFlowTag: 'investing',
  },
  { code: '2000', name: 'Payables', type: 'liability', normalSide: 'credit', cashFlowTag: null },
  {
    code: '3000',
    name: 'Capital',
    type: 'equity',
    normalSide: 'credit',
    cashFlowTag: 'financing',
  },
  { code: '4000', name: 'Sales', type: 'income', normalSide: 'credit', cashFlowTag: 'operating' },
  { code: '5000', name: 'Rent', type: 'expense', normalSide: 'debit', cashFlowTag: 'operating' },
] as const;

const RECEIVABLES_ACCOUNT = {
  code: '1100',
  name: 'Receivables',
  type: 'asset',
  normalSide: 'debit',
  cashFlowTag: null,
} as const;

export async function seedReportChart(
  db: Db,
  world: World,
  options: { includeReceivables?: boolean | undefined; skipExisting?: boolean | undefined } = {},
): Promise<ReadonlyMap<string, string>> {
  const chart = options.includeReceivables
    ? [BASE_REPORT_CHART[0], RECEIVABLES_ACCOUNT, ...BASE_REPORT_CHART.slice(1)]
    : BASE_REPORT_CHART;
  return withTx(db, world.scope, world.user, async (tx) => {
    let toInsert = chart;
    if (options.skipExisting) {
      const existing = await tx
        .select({ code: glAccounts.code })
        .from(glAccounts)
        .where(scoped(world.scope).where(glAccounts));
      const codes = new Set(existing.map((row) => row.code));
      toInsert = chart.filter((row) => !codes.has(row.code));
    }
    const rows =
      toInsert.length > 0
        ? await tx
            .insert(glAccounts)
            .values(
              toInsert.map((row) => ({ ...world.scope, ...row, effectiveFrom: '2000-01-01' })),
            )
            .returning({ id: glAccounts.id, code: glAccounts.code })
        : [];
    return new Map(rows.map(({ id, code }) => [code, id]));
  });
}

export async function setupStatementFixture(
  harness: LoaderHarness,
  setCurrent: (w: World) => void,
  caller: unknown,
  audit: AuditService,
  kinds: readonly ReportLayoutKind[],
  options: { includeReceivables?: boolean; layoutPrefix?: string } = {},
): Promise<StatementFixture> {
  const world = await harness.newWorld();
  await harness.seedBooks(world, { state: 'trial', generation: 1 });
  setCurrent(world);
  const accountIds = await seedReportChart(harness.db, world, {
    includeReceivables: options.includeReceivables,
  });
  const examples = new ExampleConfigRegistry();
  examples.register(reportLayoutsExampleSource);
  const poster = { unpostedCount: () => Promise.resolve(0) };
  const layouts = new ReportLayoutsService(harness.db, caller as never, audit);
  const prefix = options.layoutPrefix ?? 'F26';
  for (const kind of kinds) {
    const layout = await layouts.create({ kind, name: `${prefix} ${kind}` }, randomUUID());
    await layouts.activate(layout.id, { expectedVersion: layout.version }, randomUUID());
  }
  return {
    world,
    statements: new StatementsService(
      harness.db,
      caller as never,
      audit,
      poster as never,
      examples,
    ),
    layouts,
    examples,
    accountIds,
    poster,
  };
}

export async function insertReportJournal(
  db: Db,
  world: World,
  accountingDate: string,
  lines: readonly GlReportFixtureLine[],
  generation = 1,
  label = 'statement_fixture',
): Promise<void> {
  await withTx(db, world.scope, world.user, async (tx) => {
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
    const totalNpr = moneyToString(
      lines.reduce((sum, line) => sum.plus(parseMoney(line.debit)), new Dec(0)),
    );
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

export async function createSiblingEntity(
  harness: LoaderHarness,
  world: World,
  codePrefix = 'GLR',
  label = 'gl_report_fixture',
): Promise<World> {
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

export function createGlReportHelpers(
  getHarness: () => LoaderHarness,
  label = 'gl_report_fixture',
) {
  return {
    journal: (
      world: World,
      accountingDate: string,
      lines: readonly GlReportFixtureLine[],
      generation = 1,
    ) => insertReportJournal(getHarness().db, world, accountingDate, lines, generation, label),
    createSiblingEntity: (world: World, codePrefix = 'GLR') =>
      createSiblingEntity(getHarness(), world, codePrefix, label),
  };
}
