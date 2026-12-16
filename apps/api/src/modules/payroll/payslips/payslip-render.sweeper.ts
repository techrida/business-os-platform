// Payslip render sweeper, processor and scheduler (P7 unit F31): turns each published payslip of a locked run into
// a PDF document owned by the payslip. Every minute the sweep finds due payslips across tenants; a publish nudges
// the one job. The slow Chromium call runs outside any transaction; the row is locked and rechecked before storing.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  documents,
  documentVersions,
  employees,
  fiscalPeriods,
  organizations,
  payrollComponents,
  payrollRuns,
  payslipLines,
  payslips,
  scoped,
} from '@bos/db';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { and, asc, eq, exists, inArray, lt, notExists, sql } from 'drizzle-orm';
import type { Job, Queue } from 'bullmq';

import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { TenantRunner, type TenantSweepResult } from '../../../platform/db/tenant-run';
import { READ_ONLY, systemActor, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { renderPayslipHtml, payslipPdfFilename, type PayslipView } from './payslip-html';
import { PAYSLIP_OWNER_TYPE, PAYSLIP_RENDER_JOB_PREFIX } from './payslips.constants';
import {
  PayslipRenderOneJobSchema,
  PAYSLIP_RENDER_ONE_JOB,
  PAYSLIP_RENDER_QUEUE,
  PAYSLIP_RENDER_STUCK_AFTER_MS,
  PAYSLIP_RENDER_SWEEP_EVERY_MS,
  PAYSLIP_RENDER_SWEEP_JOB,
} from './payslip-render.constants';

export const PAYSLIP_RENDER_PDF = Symbol('PAYSLIP_RENDER_PDF');
export interface PayslipPdfRenderer {
  htmlToPdf(html: string): Promise<Buffer>;
}
export type PayslipRenderOutcome = 'rendered' | 'skipped' | 'failed';

/**
 * A payslip needs a render when it has no document yet, or (a stuck document) when no version of that document is
 * clean or quarantined and the document is older than PAYSLIP_RENDER_STUCK_AFTER_MS. A drizzle SQL fragment on the
 * outer `payslips` row; both subqueries match on tenant and document id.
 */
function needsRender(db: Db | DbTransaction) {
  const readyVersion = db
    .select({ one: sql`1` })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.tenantId, payslips.tenantId),
        eq(documentVersions.documentId, payslips.documentId),
        inArray(documentVersions.status, ['clean', 'quarantined']),
      ),
    );
  const oldDocument = db
    .select({ one: sql`1` })
    .from(documents)
    .where(
      and(
        eq(documents.tenantId, payslips.tenantId),
        eq(documents.id, payslips.documentId),
        lt(
          documents.createdAt,
          sql`now() - (${PAYSLIP_RENDER_STUCK_AFTER_MS}::int * interval '1 millisecond')`,
        ),
      ),
    );
  return sql`(${payslips.documentId} IS NULL OR (${notExists(readyVersion)} AND ${exists(oldDocument)}))`;
}

const joinedRun = and(
  eq(payrollRuns.tenantId, payslips.tenantId),
  eq(payrollRuns.organizationId, payslips.organizationId),
  eq(payrollRuns.id, payslips.runId),
);

async function loadView(
  tx: DbTransaction,
  scope: TxScope,
  payslipId: string,
): Promise<PayslipView | undefined> {
  const [row] = await tx
    .select({
      gross: payslips.gross,
      deductions: payslips.deductions,
      net: payslips.net,
      companyLegalName: organizations.legalName,
      employeeName: employees.legalName,
      employeeNo: employees.employeeNo,
      periodName: fiscalPeriods.name,
      periodStart: fiscalPeriods.startDate,
      periodEnd: fiscalPeriods.endDate,
    })
    .from(payslips)
    .innerJoin(payrollRuns, joinedRun)
    .innerJoin(
      fiscalPeriods,
      and(
        eq(fiscalPeriods.tenantId, payrollRuns.tenantId),
        eq(fiscalPeriods.organizationId, payrollRuns.organizationId),
        eq(fiscalPeriods.id, payrollRuns.fiscalPeriodId),
      ),
    )
    .innerJoin(
      organizations,
      and(
        eq(organizations.tenantId, payslips.tenantId),
        eq(organizations.id, payslips.organizationId),
      ),
    )
    .innerJoin(
      employees,
      and(
        eq(employees.tenantId, payslips.tenantId),
        eq(employees.organizationId, payslips.organizationId),
        eq(employees.id, payslips.employeeId),
      ),
    )
    .where(
      scoped(scope).where(
        payslips,
        and(
          eq(payslips.id, payslipId),
          eq(payslips.status, 'published'),
          eq(payrollRuns.status, 'locked'),
          needsRender(tx),
        ),
      ),
    )
    .limit(1);
  if (row === undefined) return undefined;

  const lines = await tx
    .select({
      code: payrollComponents.code,
      name: payrollComponents.name,
      kind: payrollComponents.kind,
      amount: payslipLines.amount,
    })
    .from(payslipLines)
    .innerJoin(
      payrollComponents,
      and(
        eq(payrollComponents.tenantId, payslipLines.tenantId),
        eq(payrollComponents.organizationId, payslipLines.organizationId),
        eq(payrollComponents.id, payslipLines.componentId),
      ),
    )
    .where(scoped(scope).where(payslipLines, eq(payslipLines.payslipId, payslipId)))
    .orderBy(asc(payrollComponents.sort), asc(payrollComponents.code));

  const line = (l: (typeof lines)[number]) => ({ code: l.code, name: l.name, amount: l.amount });
  return {
    companyLegalName: row.companyLegalName,
    employeeName: row.employeeName,
    employeeNo: row.employeeNo,
    periodName: row.periodName,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    earnings: lines.filter((l) => l.kind === 'earning').map(line),
    deductions: lines
      .filter((l) => l.kind === 'deduction' || l.kind === 'recovery')
      .map(line),
    employerContributions: lines
      .filter((l) => l.kind === 'employer_contribution')
      .map(line),
    gross: row.gross,
    totalDeductions: row.deductions,
    net: row.net,
  };
}

@Injectable()
export class PayslipRenderSweeper {
  private readonly logger = new Logger(PayslipRenderSweeper.name);

  constructor(
    private readonly tenants: TenantRunner,
    private readonly documents: DocumentsService,
    @Inject(PAYSLIP_RENDER_PDF) private readonly pdf: PayslipPdfRenderer,
  ) {}

  sweep(): Promise<TenantSweepResult> {
    return this.tenants.forEachTenant(PAYSLIP_RENDER_JOB_PREFIX, async (scope, actor) => {
      const due = await this.tenants.runInTenant(
        scope,
        actor,
        async (tx) =>
          await tx
            .select({ organizationId: payslips.organizationId, id: payslips.id })
            .from(payslips)
            .innerJoin(payrollRuns, joinedRun)
            .where(
              and(
                eq(payslips.tenantId, scope.tenantId),
                eq(payslips.status, 'published'),
                eq(payrollRuns.status, 'locked'),
                needsRender(tx),
              ),
            )
            .orderBy(asc(payslips.publishedAt), asc(payslips.id))
            .limit(20),
        READ_ONLY,
      );
      for (const row of due) {
        await this.renderOne(
          { tenantId: scope.tenantId, organizationId: row.organizationId },
          row.id,
        );
      }
    });
  }

  async renderOne(scope: TxScope, payslipId: string): Promise<PayslipRenderOutcome> {
    const actor = systemActor(PAYSLIP_RENDER_JOB_PREFIX);
    const view = await this.tenants.runInTenant(
      scope,
      actor,
      async (tx) => await loadView(tx, scope, payslipId),
      READ_ONLY,
    );
    if (view === undefined) return 'skipped';
    let created: { documentId: string; versionId: string } | undefined;
    try {
      const bytes = await this.pdf.htmlToPdf(renderPayslipHtml(view));
      const file = {
        filename: payslipPdfFilename(view.periodName),
        declaredMime: 'application/pdf',
        bytes,
      };
      created = await this.tenants.runInTenant(scope, actor, async (tx) => {
        const [row] = await tx
          .select({
            status: payslips.status,
            needsRender: sql<boolean>`${needsRender(tx)}`,
          })
          .from(payslips)
          .where(scoped(scope).where(payslips, eq(payslips.id, payslipId)))
          .for('update');
        if (row === undefined || row.status !== 'published' || !row.needsRender) return undefined;
        const c = await this.documents.createGenerated(
          tx,
          { ownerType: PAYSLIP_OWNER_TYPE, ownerId: payslipId },
          file,
        );
        await tx
          .update(payslips)
          .set({ documentId: c.documentId, updatedAt: new Date() })
          .where(scoped(scope).where(payslips, eq(payslips.id, payslipId)));
        return c;
      });
      if (created === undefined) return 'skipped';
      await this.documents.receiveGenerated(created, file, { scope, actor });
      return 'rendered';
    } catch (error) {
      const kind = error instanceof Error ? error.name : 'unknown';
      this.logger.warn(`payslip render failed: payslip=${payslipId} kind=${kind}`);
      if (created !== undefined) {
        try {
          await this.tenants.runInTenant(scope, actor, async (tx) => {
            await tx
              .update(payslips)
              .set({ documentId: null, updatedAt: new Date() })
              .where(
                scoped(scope).where(
                  payslips,
                  and(
                    eq(payslips.id, payslipId),
                    eq(payslips.documentId, created!.documentId),
                  ),
                ),
              );
          });
        } catch {
          this.logger.error(
            `payslip render: could not clear the document: payslip=${payslipId}`,
          );
        }
      }
      return 'failed';
    }
  }
}

@Processor(PAYSLIP_RENDER_QUEUE)
export class PayslipRenderProcessor extends WorkerHost {
  constructor(private readonly sweeper: PayslipRenderSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === PAYSLIP_RENDER_SWEEP_JOB) {
      await this.sweeper.sweep();
      return;
    }
    if (job.name === PAYSLIP_RENDER_ONE_JOB) {
      const { tenantId, organizationId, payslipId } = PayslipRenderOneJobSchema.parse(job.data);
      await this.sweeper.renderOne({ tenantId, organizationId }, payslipId);
      return;
    }
    throw new Error(`Unknown payslip render job: ${job.name}`);
  }
}

@Injectable()
export class PayslipRenderScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(PAYSLIP_RENDER_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      PAYSLIP_RENDER_SWEEP_JOB,
      { every: PAYSLIP_RENDER_SWEEP_EVERY_MS },
      { name: PAYSLIP_RENDER_SWEEP_JOB, opts: { removeOnComplete: 5, removeOnFail: 20 } },
    );
  }
}
