// Delivery note worker. A shared document render handler sweeps dispatched orders per tenant, stores one clean PDF,
// retries failures with the invoice and purchase-order policy, and ignores signed-note uploads by people.
import { DEFAULT_DATE_FORMAT, DEFAULT_NUMBER_SYSTEMS, SETTINGS } from '@bos/contracts';
import { deliveryOrders, documents, organizations, scoped } from '@bos/db';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, exists, inArray, isNull, lt, not, notExists, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import { READ_ONLY, systemActor, type Actor, type TxScope } from '../../../../platform/db/tx';
import { freezeEntityLogo } from '../../../invoices/render/frozen-logo';
import {
  clearRenderFailure,
  discardUnfilledDocument,
  filledVersion,
  recordRenderFailure,
  renderHeldBack,
  unrefusedUpload,
  type RecordedFailure,
  type RenderFailureOwner,
} from '../../../invoices/render/render-failures';
import { DocumentLogoUnavailableError } from '../../../quotations/render/issuer';
import { GotenbergError } from '../../../quotations/render/gotenberg.client';
import type {
  Clock,
  PdfRenderer,
  RenderAudit,
  RenderDocuments,
  RenderLogos,
  RenderSettings,
} from '../../../quotations/render/quotation-render.sweeper';
import { ABANDONED_KIND } from '../../../quotations/render/quotation-render.sweeper';
import {
  DELIVERY_NOTE_RENDER_JOB_PREFIX,
  DELIVERY_ORDER_OWNER_TYPE,
} from './delivery-order-owner.policy';
import { renderDeliveryNoteHtml } from './delivery-note-html';
import {
  deliveryNotePdfFilename,
  RenderSourceMissingError,
  toDeliveryNoteRenderView,
} from './delivery-note-view';
import { loadDeliveryOrderView } from '../delivery-orders.read';
import {
  DELIVERY_NOTE_RENDER_ONE_JOB,
  DELIVERY_NOTE_RENDER_QUEUE,
} from './delivery-note-render.nudge';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import { runWithTenantScope } from '../../../../platform/db/tenant-scope';
import { assertSweepSucceeded } from '../../../../platform/db/tenant-sweep';
import type { DocumentRenderHandler } from '../../../../platform/render/document-render.registry';

export const DELIVERY_NOTE_RENDER_SWEEP_JOB = 'delivery-order.render.sweep';
export const SWEEP_EVERY_MS = 60_000;
export const ORPHAN_AFTER_MS = 10 * 60_000;
const BATCH = 10;
const ORPHAN_BATCH = 50;

export const DELIVERY_NOTE_RENDER_STORE = Symbol('DELIVERY_NOTE_RENDER_STORE');
export const DELIVERY_NOTE_RENDER_DOCUMENTS = Symbol('DELIVERY_NOTE_RENDER_DOCUMENTS');
export const DELIVERY_NOTE_RENDER_SETTINGS = Symbol('DELIVERY_NOTE_RENDER_SETTINGS');
export const DELIVERY_NOTE_RENDER_PDF = Symbol('DELIVERY_NOTE_RENDER_PDF');
export const DELIVERY_NOTE_RENDER_CLOCK = Symbol('DELIVERY_NOTE_RENDER_CLOCK');
export const DELIVERY_NOTE_RENDER_LOGOS = Symbol('DELIVERY_NOTE_RENDER_LOGOS');
export const DELIVERY_NOTE_RENDER_AUDIT = Symbol('DELIVERY_NOTE_RENDER_AUDIT');

export interface RenderCandidate {
  tenantId: string;
  organizationId: string;
  deliveryOrderId: string;
}

export interface RenderSource {
  view: Awaited<ReturnType<typeof loadDeliveryOrderView>>;
  sellerLegalName: string;
}

export interface OrphanDocument {
  tenantId: string;
  organizationId: string;
  documentId: string;
}

export interface RenderStore {
  candidates(
    tx: DbTransaction,
    scope: TxScope,
    now: Date,
    limit: number,
    after?: string,
  ): Promise<RenderCandidate[]>;
  candidatesOf(
    tx: DbTransaction,
    scope: TxScope,
    deliveryOrderId: string,
    now: Date,
  ): Promise<RenderCandidate[]>;
  load(tx: DbTransaction, c: RenderCandidate): Promise<RenderSource | undefined>;
  lockAndHasDocument(tx: DbTransaction, c: RenderCandidate): Promise<boolean>;
  orphans(tx: DbTransaction, cutoff: Date, limit: number): Promise<OrphanDocument[]>;
  removeOrphan(
    tx: DbTransaction,
    o: OrphanDocument,
    now: Date,
  ): Promise<RenderCandidate | undefined>;
  discardUnfilled(
    tx: DbTransaction,
    c: RenderCandidate,
    documentId: string,
    now: Date,
  ): Promise<void>;
  recordFailure(
    tx: DbTransaction,
    c: RenderCandidate,
    kind: string,
    now: Date,
  ): Promise<RecordedFailure>;
  clearFailure(tx: DbTransaction, c: RenderCandidate): Promise<void>;
}

export type RenderOutcome = 'rendered' | 'failed' | 'skipped';
export interface RenderFailure {
  deliveryOrderId: string;
  kind: string;
}
export interface SweepResult {
  rendered: number;
  failed: number;
  skipped: number;
  orphansRemoved: number;
  failures: RenderFailure[];
}

export function failureKind(error: unknown): string {
  if (error instanceof GotenbergError) return `gotenberg_${error.kind}`;
  if (error instanceof RenderSourceMissingError || error instanceof DocumentLogoUnavailableError) {
    return error.kind;
  }
  if (error instanceof HttpException) return `http_${error.getStatus()}`;
  return 'error';
}

@Injectable()
export class DeliveryNoteRenderSweeper {
  private readonly logger = new Logger(DeliveryNoteRenderSweeper.name);
  /** One cursor per tenant, so a large tenant cannot starve another. */
  private readonly after = new Map<string, string>();

  constructor(
    @Inject(DELIVERY_NOTE_RENDER_STORE) private readonly store: RenderStore,
    private readonly tenants: TenantRunner,
    @Inject(DELIVERY_NOTE_RENDER_DOCUMENTS) private readonly documents: RenderDocuments,
    @Inject(DELIVERY_NOTE_RENDER_SETTINGS) private readonly settings: RenderSettings,
    @Inject(DELIVERY_NOTE_RENDER_PDF) private readonly pdf: PdfRenderer,
    @Inject(DELIVERY_NOTE_RENDER_CLOCK) private readonly clock: Clock,
    @Inject(DELIVERY_NOTE_RENDER_LOGOS) private readonly logos: RenderLogos,
    @Inject(DELIVERY_NOTE_RENDER_AUDIT) private readonly audit: RenderAudit,
  ) {}

  async sweep(tenants = this.tenants): Promise<SweepResult> {
    const total: SweepResult = {
      rendered: 0,
      failed: 0,
      skipped: 0,
      orphansRemoved: 0,
      failures: [],
    };
    const swept = await tenants.forEachTenant(
      DELIVERY_NOTE_RENDER_SWEEP_JOB,
      async (scope, actor) => {
        const result = await this.sweepTenant(scope, actor);
        total.rendered += result.rendered;
        total.failed += result.failed;
        total.skipped += result.skipped;
        total.orphansRemoved += result.orphansRemoved;
        total.failures.push(...result.failures);
      },
    );
    assertSweepSucceeded(DELIVERY_NOTE_RENDER_SWEEP_JOB, swept);
    return total;
  }

  private async sweepTenant(scope: TxScope, actor: Actor): Promise<SweepResult> {
    const result: SweepResult = {
      rendered: 0,
      failed: 0,
      skipped: 0,
      orphansRemoved: 0,
      failures: [],
    };
    const now = this.clock();
    const candidates = await this.tenants.runInTenant(
      scope,
      actor,
      (tx) => this.store.candidates(tx, scope, now, BATCH, this.after.get(scope.tenantId)),
      READ_ONLY,
    );
    for (const c of candidates) {
      const { outcome, kind } = await this.attempt(c);
      this.after.set(scope.tenantId, c.deliveryOrderId);
      result[outcome] += 1;
      if (kind !== undefined) result.failures.push({ deliveryOrderId: c.deliveryOrderId, kind });
    }
    result.orphansRemoved += await this.removeOrphans(scope, actor, now);
    return result;
  }

  async renderNow(scope: TxScope, deliveryOrderId: string): Promise<RenderOutcome[]> {
    return runWithTenantScope(scope.tenantId, async () => {
      const actor = systemActor(DELIVERY_NOTE_RENDER_JOB_PREFIX);
      const candidates = await this.tenants.runInTenant(
        scope,
        actor,
        (tx) => this.store.candidatesOf(tx, scope, deliveryOrderId, this.clock()),
        READ_ONLY,
      );
      const outcomes: RenderOutcome[] = [];
      for (const c of candidates) outcomes.push((await this.attempt(c)).outcome);
      return outcomes;
    });
  }

  async renderOne(c: RenderCandidate): Promise<RenderOutcome> {
    return (await this.attempt(c)).outcome;
  }

  private async attempt(c: RenderCandidate): Promise<{ outcome: RenderOutcome; kind?: string }> {
    const scope: TxScope = { tenantId: c.tenantId, organizationId: c.organizationId };
    const actor = systemActor(DELIVERY_NOTE_RENDER_JOB_PREFIX);
    let created: { documentId: string } | undefined;
    try {
      const source = await this.tenants.runInTenant(
        scope,
        actor,
        (tx) => this.store.load(tx, c),
        READ_ONLY,
      );
      if (source === undefined) throw new RenderSourceMissingError();
      const pan = SETTINGS['entity.pan_vat_no'].safeParse(
        await this.settings.get(scope, 'entity.pan_vat_no'),
      );
      const numberSystems = SETTINGS['format.number_systems'].safeParse(
        await this.settings.get(scope, 'format.number_systems'),
      );
      const dateFormat = SETTINGS['format.date'].safeParse(
        await this.settings.get(scope, 'format.date'),
      );
      const noteView = toDeliveryNoteRenderView(source.view, {
        legalName: source.sellerLegalName,
        panVatNo: pan.success ? pan.data : null,
      });
      const html = renderDeliveryNoteHtml(noteView, {
        numberSystems: numberSystems.success ? numberSystems.data : DEFAULT_NUMBER_SYSTEMS,
        dateFormat: dateFormat.success ? dateFormat.data : DEFAULT_DATE_FORMAT,
        logoDataUrl: await freezeEntityLogo(this.settings, this.logos, scope),
      });
      const file = {
        filename: deliveryNotePdfFilename(noteView.number),
        declaredMime: 'application/pdf',
        bytes: await this.pdf.htmlToPdf(html),
      };
      const generated = await this.tenants.runInTenant(scope, actor, async (tx) =>
        (await this.store.lockAndHasDocument(tx, c))
          ? undefined
          : this.documents.createGenerated(
              tx,
              { ownerType: DELIVERY_ORDER_OWNER_TYPE, ownerId: c.deliveryOrderId },
              file,
            ),
      );
      if (generated === undefined) return { outcome: 'skipped' };
      created = generated;
      await this.documents.receiveGenerated(generated, file, { scope, actor });
      try {
        await this.tenants.runInTenant(scope, actor, (tx) => this.store.clearFailure(tx, c));
      } catch (error) {
        this.logger.error(
          `delivery note render: could not forget earlier failures: delivery_order=${c.deliveryOrderId} kind=${failureKind(error)}`,
        );
      }
      return { outcome: 'rendered' };
    } catch (error) {
      const kind = failureKind(error);
      this.logger.warn(
        `delivery note render failed: delivery_order=${c.deliveryOrderId} kind=${kind}`,
      );
      await this.noteFailure(c, scope, kind, created);
      return { outcome: 'failed', kind };
    }
  }

  private async noteFailure(
    c: RenderCandidate,
    scope: TxScope,
    kind: string,
    created: { documentId: string } | undefined,
  ): Promise<void> {
    const actor = systemActor(DELIVERY_NOTE_RENDER_JOB_PREFIX);
    if (created !== undefined) {
      try {
        await this.tenants.runInTenant(scope, actor, (tx) =>
          this.store.discardUnfilled(tx, c, created.documentId, this.clock()),
        );
      } catch (error) {
        this.logger.error(
          `delivery note render: could not remove the failed try's document: delivery_order=${c.deliveryOrderId} kind=${failureKind(error)}`,
        );
      }
    }
    try {
      await this.tenants.runInTenant(scope, actor, (tx) =>
        this.countFailure(tx, c, kind, this.clock()),
      );
    } catch (error) {
      this.logger.error(
        `delivery note render: could not record the failure: delivery_order=${c.deliveryOrderId} kind=${failureKind(error)}`,
      );
    }
  }

  private async countFailure(
    tx: DbTransaction,
    c: RenderCandidate,
    kind: string,
    now: Date,
  ): Promise<void> {
    const recorded = await this.store.recordFailure(tx, c, kind, now);
    if (!recorded.givenUp) return;
    await this.audit.record(tx, {
      action: 'delivery_order.pdf_render_failed',
      entityType: 'delivery_orders',
      entityId: c.deliveryOrderId,
      after: { attempts: recorded.attempts, failureKind: kind },
    });
    this.logger.error(
      `delivery note render given up: delivery_order=${c.deliveryOrderId} attempts=${recorded.attempts} kind=${kind}`,
    );
  }

  private async removeOrphans(scope: TxScope, actor: Actor, now: Date): Promise<number> {
    const rows = await this.tenants.runInTenant(
      scope,
      actor,
      (tx) => this.store.orphans(tx, new Date(now.getTime() - ORPHAN_AFTER_MS), ORPHAN_BATCH),
      READ_ONLY,
    );
    let removed = 0;
    for (const orphan of rows) {
      try {
        const orphanScope: TxScope = {
          tenantId: orphan.tenantId,
          organizationId: orphan.organizationId,
        };
        const owner = await this.tenants.runInTenant(orphanScope, actor, async (tx) => {
          const found = await this.store.removeOrphan(tx, orphan, now);
          if (found !== undefined) await this.countFailure(tx, found, ABANDONED_KIND, now);
          return found;
        });
        if (owner === undefined) continue;
        this.logger.warn(
          `delivery note render failed: delivery_order=${owner.deliveryOrderId} kind=${ABANDONED_KIND}`,
        );
        removed += 1;
      } catch (error) {
        this.logger.error(
          `delivery note render: could not remove an orphan document: document=${orphan.documentId} kind=${failureKind(error)}`,
        );
      }
    }
    return removed;
  }
}

const ownerOf = (c: RenderCandidate): RenderFailureOwner => ({
  tenantId: c.tenantId,
  organizationId: c.organizationId,
  ownerType: DELIVERY_ORDER_OWNER_TYPE,
  ownerId: c.deliveryOrderId,
});

/** Only a generated delivery note blocks a candidate; a signed copy uploaded by a person does not. */
function renderDue(db: Db, now: Date) {
  const hasLiveNote = db
    .select({ one: sql`1` })
    .from(documents)
    .where(
      and(
        eq(documents.tenantId, deliveryOrders.tenantId),
        eq(documents.organizationId, deliveryOrders.organizationId),
        eq(documents.ownerType, DELIVERY_ORDER_OWNER_TYPE),
        eq(documents.ownerId, deliveryOrders.id),
        isNull(documents.createdBy),
        isNull(documents.removedAt),
        exists(unrefusedUpload(db, documents.tenantId, documents.id)),
      ),
    );
  return and(
    inArray(deliveryOrders.status, ['dispatched', 'delivered']),
    notExists(hasLiveNote),
    not(
      renderHeldBack(
        db,
        DELIVERY_ORDER_OWNER_TYPE,
        {
          tenantId: deliveryOrders.tenantId,
          organizationId: deliveryOrders.organizationId,
          id: deliveryOrders.id,
        },
        now,
      ),
    ),
  );
}

export function drizzleDeliveryNoteRenderStore(db: Db): RenderStore {
  return {
    async candidates(tx, scope, now, limit, after) {
      const page = (cursor?: string) =>
        tx
          .select({
            tenantId: deliveryOrders.tenantId,
            organizationId: deliveryOrders.organizationId,
            deliveryOrderId: deliveryOrders.id,
          })
          .from(deliveryOrders)
          .where(
            and(
              eq(deliveryOrders.tenantId, scope.tenantId),
              eq(deliveryOrders.organizationId, scope.organizationId),
              renderDue(db, now),
              cursor === undefined
                ? undefined
                : sql`(${deliveryOrders.createdAt}, ${deliveryOrders.id}) >
                    (SELECT created_at, id FROM ${deliveryOrders}
                      WHERE id = ${cursor} AND tenant_id = ${scope.tenantId}
                        AND organization_id = ${scope.organizationId})`,
            ),
          )
          .orderBy(asc(deliveryOrders.createdAt), asc(deliveryOrders.id))
          .limit(limit);
      const next = await page(after);
      return next.length > 0 || after === undefined ? next : page();
    },

    async candidatesOf(tx, scope, deliveryOrderId, now) {
      return tx
        .select({
          tenantId: deliveryOrders.tenantId,
          organizationId: deliveryOrders.organizationId,
          deliveryOrderId: deliveryOrders.id,
        })
        .from(deliveryOrders)
        .where(
          and(
            eq(deliveryOrders.tenantId, scope.tenantId),
            eq(deliveryOrders.organizationId, scope.organizationId),
            eq(deliveryOrders.id, deliveryOrderId),
            renderDue(db, now),
          ),
        )
        .orderBy(asc(deliveryOrders.createdAt), asc(deliveryOrders.id));
    },

    async load(tx, c) {
      const scope = { tenantId: c.tenantId, organizationId: c.organizationId };
      let view;
      try {
        view = await loadDeliveryOrderView(tx, scope, c.deliveryOrderId, {
          showCost: false,
          mayPrepare: false,
          mayDispatch: false,
          mayAcknowledge: false,
          mayReturn: false,
        });
      } catch (error) {
        if (error instanceof HttpException && error.getStatus() === 404) return undefined;
        throw error;
      }
      const [seller] = await tx
        .select({ legalName: organizations.legalName })
        .from(organizations)
        .where(and(eq(organizations.tenantId, c.tenantId), eq(organizations.id, c.organizationId)))
        .limit(1);
      return seller === undefined ? undefined : { view, sellerLegalName: seller.legalName };
    },

    async lockAndHasDocument(tx, c) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`delivery-note-render:${c.deliveryOrderId}`}))`,
      );
      const [found] = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          scoped({ tenantId: c.tenantId, organizationId: c.organizationId }).where(
            documents,
            and(
              eq(documents.ownerType, DELIVERY_ORDER_OWNER_TYPE),
              eq(documents.ownerId, c.deliveryOrderId),
              isNull(documents.createdBy),
              isNull(documents.removedAt),
              exists(unrefusedUpload(tx, documents.tenantId, documents.id)),
            ),
          ),
        )
        .limit(1);
      return found !== undefined;
    },

    async orphans(tx, cutoff, limit) {
      return tx
        .select({
          tenantId: documents.tenantId,
          organizationId: documents.organizationId,
          documentId: documents.id,
        })
        .from(documents)
        .where(
          and(
            eq(documents.ownerType, DELIVERY_ORDER_OWNER_TYPE),
            isNull(documents.createdBy),
            isNull(documents.removedAt),
            lt(documents.createdAt, cutoff),
            notExists(filledVersion(tx, documents.tenantId, documents.id)),
          ),
        )
        .orderBy(asc(documents.createdAt))
        .limit(limit);
    },

    async removeOrphan(tx, o, now) {
      const [removed] = await tx
        .update(documents)
        .set({ removedAt: now, updatedAt: now })
        .where(
          and(
            eq(documents.tenantId, o.tenantId),
            eq(documents.organizationId, o.organizationId),
            eq(documents.id, o.documentId),
            eq(documents.ownerType, DELIVERY_ORDER_OWNER_TYPE),
            isNull(documents.createdBy),
            isNull(documents.removedAt),
            notExists(filledVersion(tx, documents.tenantId, documents.id)),
          ),
        )
        .returning({ deliveryOrderId: documents.ownerId });
      if (removed === undefined) return undefined;
      const scope = { tenantId: o.tenantId, organizationId: o.organizationId };
      const [order] = await tx
        .select({ id: deliveryOrders.id })
        .from(deliveryOrders)
        .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, removed.deliveryOrderId)))
        .limit(1);
      return order === undefined ? undefined : { ...scope, deliveryOrderId: order.id };
    },

    discardUnfilled(tx, c, documentId, now) {
      return discardUnfilledDocument(tx, ownerOf(c), documentId, now);
    },

    recordFailure(tx, c, kind, now) {
      return recordRenderFailure(tx, ownerOf(c), kind, now);
    },

    clearFailure(tx, c) {
      return clearRenderFailure(tx, ownerOf(c));
    },
  };
}

export function deliveryNoteRenderHandler(
  sweeper: DeliveryNoteRenderSweeper,
  tenants: TenantRunner,
): DocumentRenderHandler {
  return {
    kind: 'delivery_order',
    sweep: () => sweeper.sweep(tenants),
    renderNow: async (scope, id) => {
      await runWithTenantScope(scope.tenantId, () => sweeper.renderNow(scope, id));
    },
  };
}

export { DELIVERY_NOTE_RENDER_ONE_JOB, DELIVERY_NOTE_RENDER_QUEUE };
