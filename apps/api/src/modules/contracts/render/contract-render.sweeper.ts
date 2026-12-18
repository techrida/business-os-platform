// The contract render sweeper (worker only, C14): every minute it finds contract versions that left draft and have
// no PDF yet, renders each (frozen clauses -> HTML -> Gotenberg -> PDF), stores the PDF as a generated document of the
// version and records its SHA-256 on the version. Each version is claimed with one conditional UPDATE first, so two
// workers never render the same version; failures are retried after the shared pauses (render-retry.ts) and the last
// one is audited. Shaped like a document render handler (sweep, renderOne) so the one render pipeline can take it.
import { createHash } from 'node:crypto';

import { type ContractClause, TemplateSnapshotSchema } from '@bos/contracts';
import { contracts, contractVersions } from '@bos/db';
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, Optional } from '@nestjs/common';
import { type Job, Queue } from 'bullmq';
import { and, asc, eq, lt, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import {
  DB,
  type Db,
  type DbTransaction,
  type TenantSweepResult,
} from '../../../platform/db/db.module';
import { TenantRunner } from '../../../platform/db/tenant-run';
import { assertSweepSucceeded } from '../../../platform/db/tenant-sweep';
import { type Actor, READ_ONLY, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { failureKind } from '../../quotations/render/quotation-render.sweeper';
import { MAX_RENDER_ATTEMPTS, nextRetryPauseMs } from '../../quotations/render/render-retry';
import {
  CONTRACT_RENDER_JOB_PREFIX,
  CONTRACT_VERSION_OWNER_TYPE,
} from '../contract-document.policy';
import { contractPdfFilename, renderContractHtml, type ContractRenderView } from './contract-html';

export { CONTRACT_RENDER_JOB_PREFIX } from '../contract-document.policy';
export const CONTRACT_RENDER_QUEUE = 'contract-render';
export const CONTRACT_RENDER_SWEEP_JOB = 'contract-render.sweep';
export const CONTRACT_RENDER_EVERY_MS = 60000;
export const CONTRACT_RENDER_BATCH = 20;
export const CONTRACT_RENDER_STALE_MS = 10 * 60000;
export const CONTRACT_RENDER_PDF = Symbol('CONTRACT_RENDER_PDF');
export const CONTRACT_RENDER_CLOCK = Symbol('CONTRACT_RENDER_CLOCK');

/** Loads a contract version and its frozen render view for PDF generation (render + executed-copy sweepers). */
export async function loadContractRenderView(
  tx: DbTransaction,
  scope: TxScope,
  versionId: string,
): Promise<{ contractId: string; view: ContractRenderView } | undefined> {
  const [row] = await tx
    .select({
      contractId: contractVersions.contractId,
      versionNo: contractVersions.versionNo,
      clauses: contractVersions.clauses,
      templateSnapshot: contractVersions.templateSnapshot,
      number: contracts.number,
      title: sql<
        string | null
      >`coalesce(${contractVersions.submittedTitle}, ${contractVersions.mergedValues}->>'contract.title')`,
      customerLegalName: sql<
        string | null
      >`coalesce(${contractVersions.submittedCustomerName}, ${contractVersions.mergedValues}->>'customer.legal_name')`,
      issuerLegalName: sql<
        string | null
      >`coalesce(${contractVersions.submittedIssuerName}, ${contractVersions.mergedValues}->>'issuer.legal_name')`,
    })
    .from(contractVersions)
    .innerJoin(
      contracts,
      and(
        eq(contracts.tenantId, contractVersions.tenantId),
        eq(contracts.organizationId, contractVersions.organizationId),
        eq(contracts.id, contractVersions.contractId),
      ),
    )
    .where(
      and(
        eq(contractVersions.tenantId, scope.tenantId),
        eq(contractVersions.organizationId, scope.organizationId),
        eq(contractVersions.id, versionId),
      ),
    )
    .limit(1);
  if (row === undefined) return undefined;
  if (row.title === null || row.customerLegalName === null || row.issuerLegalName === null) {
    throw new Error('contract version has no submitted title or party labels');
  }
  const snapshot = TemplateSnapshotSchema.parse(row.templateSnapshot);
  return {
    contractId: row.contractId,
    view: {
      number: row.number,
      title: row.title,
      versionNo: row.versionNo,
      issuerLegalName: row.issuerLegalName,
      customerLegalName: row.customerLegalName,
      clauses: row.clauses as ContractClause[],
      signature: snapshot.signatureBlock,
      sample: false,
    },
  };
}

export interface ContractRenderSweepResult {
  rendered: number;
  failed: number;
  skipped: number;
  /** The tenant pass: failed tenants fail the job (assertSweepSucceeded); `missing` is ignored (R-80). */
  tenants: TenantSweepResult;
}

/** One version due a render, with the state it was read in (the claim re-checks it). */
export interface ContractRenderCandidate {
  tenantId: string;
  organizationId: string;
  versionId: string;
  renderState: 'none' | 'pending' | 'failed' | 'rendered';
  renderAttempts: number;
}

export type ContractRenderOutcome = 'rendered' | 'failed' | 'skipped';

/** Statuses whose content may still change: never rendered. */
const NOT_RENDERABLE = ['draft', 'returned', 'discarded'] as const;

@Injectable()
export class ContractRenderSweeper {
  private readonly logger = new Logger(ContractRenderSweeper.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    @Inject(CONTRACT_RENDER_PDF)
    private readonly pdf: { htmlToPdf(html: string): Promise<Buffer> },
    @Optional()
    @Inject(CONTRACT_RENDER_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** One pass over every tenant: each version due a render, one at a time (Chromium is the scarce resource). */
  async sweep(): Promise<ContractRenderSweepResult> {
    const result = { rendered: 0, failed: 0, skipped: 0 };
    const now = this.clock();
    const tenants = await this.tenants.forEachTenant(
      CONTRACT_RENDER_JOB_PREFIX,
      async (tenantScope, actor) => {
        const candidates = await this.tenants.runInTenant(
          tenantScope,
          actor,
          (tx) => this.candidates(tx, tenantScope.tenantId, now),
          READ_ONLY,
        );
        for (const c of candidates) result[await this.renderOne(c, actor)] += 1;
      },
    );
    return { ...result, tenants };
  }

  /**
   * Versions of this tenant (every entity) that left draft and need a render now, oldest first: never rendered, a
   * claim left by a worker that died, or a failure whose pause is over and whose tries are not used up.
   */
  private async candidates(
    tx: Parameters<Parameters<TenantRunner['runInTenant']>[2]>[0],
    tenantId: string,
    now: Date,
  ): Promise<ContractRenderCandidate[]> {
    const retryable: SQL[] = [];
    for (let attempts = 1; attempts < MAX_RENDER_ATTEMPTS; attempts += 1) {
      const pause = nextRetryPauseMs(attempts) ?? 0;
      retryable.push(
        and(
          eq(contractVersions.renderState, 'failed'),
          eq(contractVersions.renderAttempts, attempts),
          lte(contractVersions.updatedAt, new Date(now.getTime() - pause)),
        )!,
      );
    }
    return tx
      .select({
        tenantId: contractVersions.tenantId,
        organizationId: contractVersions.organizationId,
        versionId: contractVersions.id,
        renderState: contractVersions.renderState,
        renderAttempts: contractVersions.renderAttempts,
      })
      .from(contractVersions)
      .where(
        and(
          eq(contractVersions.tenantId, tenantId),
          notInArray(contractVersions.status, [...NOT_RENDERABLE]),
          or(
            eq(contractVersions.renderState, 'none'),
            and(
              eq(contractVersions.renderState, 'pending'),
              lt(
                contractVersions.renderClaimedAt,
                new Date(now.getTime() - CONTRACT_RENDER_STALE_MS),
              ),
            ),
            ...retryable,
          ),
        ),
      )
      .orderBy(asc(contractVersions.updatedAt))
      .limit(CONTRACT_RENDER_BATCH);
  }

  /**
   * One version, in its own entity: claim it, render, store the PDF as a generated document, record its hash. The
   * claim is the eligibility check, so a version another worker took is skipped. Public so a one-version render
   * (a nudge, or the shared render pipeline) can call it.
   */
  async renderOne(c: ContractRenderCandidate, actor: Actor): Promise<ContractRenderOutcome> {
    const scope: TxScope = {
      tenantId: c.tenantId,
      organizationId: c.organizationId,
    };
    const now = this.clock();
    const own = and(
      eq(contractVersions.tenantId, c.tenantId),
      eq(contractVersions.organizationId, c.organizationId),
      eq(contractVersions.id, c.versionId),
    );
    // The claim commits before the slow part, so other workers see `pending`. `renderClaimedAt` is this attempt's
    // token, which no other update touches (a revise moving the version to superseded keeps it): completion and
    // failure only write while the row still carries it, so a worker whose claim was taken over never writes over
    // the newer attempt. Taking over a stale `pending` row
    // re-checks the staleness in the same UPDATE, so two workers cannot both take it, and counts the abandoned
    // attempt, so a render that keeps killing its worker still stops at MAX_RENDER_ATTEMPTS.
    const reclaim = c.renderState === 'pending';
    const abandonedAttempts = reclaim ? c.renderAttempts + 1 : c.renderAttempts;
    const givenUp = reclaim && abandonedAttempts >= MAX_RENDER_ATTEMPTS;
    const claimed = await this.tenants.runInTenant(scope, actor, async (tx) => {
      const rows = await tx
        .update(contractVersions)
        .set({
          renderState: givenUp ? 'failed' : 'pending',
          renderAttempts: abandonedAttempts,
          renderClaimedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            own,
            eq(contractVersions.renderState, c.renderState),
            eq(contractVersions.renderAttempts, c.renderAttempts),
            notInArray(contractVersions.status, [...NOT_RENDERABLE]),
            reclaim
              ? lt(
                  contractVersions.renderClaimedAt,
                  new Date(now.getTime() - CONTRACT_RENDER_STALE_MS),
                )
              : undefined,
          ),
        )
        .returning({ id: contractVersions.id });
      if (rows.length === 1 && givenUp) {
        await this.audit.record(tx, {
          action: 'contract_version.pdf_render_failed',
          entityType: 'contract_versions',
          entityId: c.versionId,
          meta: { kind: 'abandoned', attempts: abandonedAttempts },
        });
      }
      return rows;
    });
    if (claimed.length !== 1) return 'skipped';
    if (givenUp) return 'failed';
    // From here on, writes match this attempt's token: still pending, with the claim's own renderClaimedAt.

    try {
      const loaded = await this.tenants.runInTenant(
        scope,
        actor,
        (tx) => loadContractRenderView(tx, scope, c.versionId),
        READ_ONLY,
      );
      if (loaded === undefined) {
        throw new Error('contract version has no submitted title or party labels');
      }
      const html = renderContractHtml(loaded.view);
      const bytes = await this.pdf.htmlToPdf(html);
      const file = {
        filename: contractPdfFilename(loaded.view.number, loaded.view.versionNo),
        declaredMime: 'application/pdf',
        bytes,
      };
      const created = await this.tenants.runInTenant(scope, actor, (tx) =>
        this.documents.createGenerated(
          tx,
          { ownerType: CONTRACT_VERSION_OWNER_TYPE, ownerId: c.versionId },
          file,
        ),
      );
      // Outside a transaction, as the quotation sweeper stores its bytes.
      await this.documents.receiveGenerated(created, file, { scope, actor });
      const sha256 = createHash('sha256').update(bytes).digest();
      const marked = await this.tenants.runInTenant(scope, actor, async (tx) =>
        tx
          .update(contractVersions)
          .set({
            renderState: 'rendered',
            renderAttempts: 0,
            renderedDocumentId: created.documentId,
            renderedSha256: sha256,
            updatedAt: this.clock(),
          })
          .where(
            and(
              own,
              eq(contractVersions.renderState, 'pending'),
              eq(contractVersions.renderClaimedAt, now),
              // Returned or discarded meanwhile: no longer this attempt's to finish (superseded still is).
              notInArray(contractVersions.status, [...NOT_RENDERABLE]),
            ),
          )
          .returning({ id: contractVersions.id }),
      );
      if (marked.length !== 1) {
        // Another attempt took the version over, or it moved on; the newer attempt owns the outcome. The file just
        // stored stays an unlinked generated document of this version.
        this.logger.warn(`contract render claim lost: version=${c.versionId}`);
        return 'skipped';
      }
      return 'rendered';
    } catch (error) {
      const kind = failureKind(error);
      const recorded = await this.tenants.runInTenant(scope, actor, async (tx) => {
        const [row] = await tx
          .update(contractVersions)
          .set({
            renderState: 'failed',
            renderAttempts: sql`${contractVersions.renderAttempts} + 1`,
            updatedAt: this.clock(),
          })
          .where(
            and(
              own,
              eq(contractVersions.renderState, 'pending'),
              eq(contractVersions.renderClaimedAt, now),
              // Returned or discarded meanwhile: no longer this attempt's to finish (superseded still is).
              notInArray(contractVersions.status, [...NOT_RENDERABLE]),
            ),
          )
          .returning({ attempts: contractVersions.renderAttempts });
        if (row !== undefined && row.attempts >= MAX_RENDER_ATTEMPTS) {
          await this.audit.record(tx, {
            action: 'contract_version.pdf_render_failed',
            entityType: 'contract_versions',
            entityId: c.versionId,
            meta: { kind, attempts: row.attempts },
          });
        }
        return row !== undefined;
      });
      if (!recorded) {
        // The claim was taken over meanwhile: the newer attempt owns the outcome, so this one counts nothing.
        this.logger.warn(`contract render claim lost: version=${c.versionId}`);
        return 'skipped';
      }
      this.logger.warn(`contract render failed: version=${c.versionId} kind=${kind}`);
      return 'failed';
    }
  }
}

@Processor(CONTRACT_RENDER_QUEUE)
export class ContractRenderProcessor extends WorkerHost {
  constructor(private readonly sweeper: ContractRenderSweeper) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name === CONTRACT_RENDER_SWEEP_JOB) {
      const result = await this.sweeper.sweep();
      assertSweepSucceeded(CONTRACT_RENDER_SWEEP_JOB, result.tenants);
      return;
    }
    // A job name nobody handles is a bug; failing keeps it visible instead of silently dropping it.
    throw new Error(`Unknown contract render job: ${job.name}`);
  }
}

/** Registers the one-minute sweep. upsertJobScheduler is idempotent, so restarts never stack schedules. */
@Injectable()
export class ContractRenderScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(CONTRACT_RENDER_QUEUE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      CONTRACT_RENDER_SWEEP_JOB,
      { every: CONTRACT_RENDER_EVERY_MS },
      {
        name: CONTRACT_RENDER_SWEEP_JOB,
        opts: { removeOnComplete: 5, removeOnFail: 20 },
      },
    );
  }
}
