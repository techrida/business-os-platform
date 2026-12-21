// Delivery note worker. A shared document render handler sweeps dispatched orders per tenant, stores one clean PDF,
// retries failures with the invoice and purchase-order policy, and ignores signed-note uploads by people.
import { DEFAULT_DATE_FORMAT, SETTINGS } from '@bos/contracts';
import { deliveryOrders, documents, organizations, scoped } from '@bos/db';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, exists, inArray, isNull, not, notExists, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../../../../platform/db/db.module';
import { READ_ONLY, systemActor, type Actor, type TxScope } from '../../../../platform/db/tx';
import { freezeEntityLogo } from '../../../invoices/render/frozen-logo';
import {
  clearRenderFailure,
  discardUnfilledDocument,
  recordRenderFailure,
  renderHeldBack,
  unrefusedUpload,
  type RecordedFailure,
} from '../../../invoices/render/render-failures';
import type {
  Clock,
  PdfRenderer,
  RenderAudit,
  RenderDocuments,
  RenderLogos,
  RenderSettings,
} from '../../../quotations/render/quotation-render.sweeper';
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
import { noteOwnerOf } from './delivery-note-state';
import { TenantRunner } from '../../../../platform/db/tenant-run';
import { runWithTenantScope } from '../../../../platform/db/tenant-scope';
import { assertSweepSucceeded } from '../../../../platform/db/tenant-sweep';
import type { DocumentRenderHandler } from '../../../../platform/render/document-render.registry';
import {
  GENERATED_RENDER_ORPHAN_AFTER_MS,
  drizzleGeneratedOrphans,
  drizzleLockAndHasGeneratedDocument,
  drizzleRemoveGeneratedOrphan,
  noteGeneratedRenderFailure,
  removeGeneratedRenderOrphans,
  renderFailureKind,
  type GeneratedFailureHooks,
} from '../../../../platform/render/generated-pdf-render.engine';

export const DELIVERY_NOTE_RENDER_SWEEP_JOB = 'delivery-order.render.sweep';
export const ORPHAN_AFTER_MS = GENERATED_RENDER_ORPHAN_AFTER_MS;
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
  return renderFailureKind(error);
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
      const dateFormat = SETTINGS['format.date'].safeParse(
        await this.settings.get(scope, 'format.date'),
      );
      const noteView = toDeliveryNoteRenderView(source.view, {
        legalName: source.sellerLegalName,
        panVatNo: pan.success ? pan.data : null,
      });
      const html = renderDeliveryNoteHtml(noteView, {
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

  private failureHooks(): GeneratedFailureHooks<RenderCandidate> {
    return {
      label: 'delivery note',
      idField: 'delivery_order',
      idOf: (c) => c.deliveryOrderId,
      jobPrefix: DELIVERY_NOTE_RENDER_JOB_PREFIX,
      logger: this.logger,
      clock: this.clock,
      runTx: (scope, actor, fn, options) => this.tenants.runInTenant(scope, actor, fn, options),
      audit: this.audit,
      failureKind,
      discardUnfilled: (tx, c, documentId, now) =>
        this.store.discardUnfilled(tx, c, documentId, now),
      recordFailure: (tx, c, kind, now) => this.store.recordFailure(tx, c, kind, now),
      givenUpAudit: (c, recorded, kind) => ({
        action: 'delivery_order.pdf_render_failed',
        entityType: 'delivery_orders',
        entityId: c.deliveryOrderId,
        after: { attempts: recorded.attempts, failureKind: kind },
      }),
    };
  }

  private async noteFailure(
    c: RenderCandidate,
    scope: TxScope,
    kind: string,
    created: { documentId: string } | undefined,
  ): Promise<void> {
    await noteGeneratedRenderFailure(this.failureHooks(), c, scope, kind, created);
  }

  private async removeOrphans(scope: TxScope, actor: Actor, now: Date): Promise<number> {
    const rows = await this.tenants.runInTenant(
      scope,
      actor,
      (tx) => this.store.orphans(tx, new Date(now.getTime() - ORPHAN_AFTER_MS), ORPHAN_BATCH),
      READ_ONLY,
    );
    return removeGeneratedRenderOrphans(
      this.failureHooks(),
      rows,
      now,
      (tx, orphan, at) => this.store.removeOrphan(tx, orphan, at),
      actor,
    );
  }
}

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

    lockAndHasDocument(tx, c) {
      return drizzleLockAndHasGeneratedDocument(tx, c, {
        lockKey: `delivery-note-render:${c.deliveryOrderId}`,
        ownerType: DELIVERY_ORDER_OWNER_TYPE,
        ownerId: c.deliveryOrderId,
        generatedOnly: true,
      });
    },

    orphans(tx, cutoff, limit) {
      return drizzleGeneratedOrphans(tx, {
        ownerType: DELIVERY_ORDER_OWNER_TYPE,
        cutoff,
        limit,
        generatedOnly: true,
      });
    },

    async removeOrphan(tx, o, now) {
      const deliveryOrderId = await drizzleRemoveGeneratedOrphan(tx, o, {
        ownerType: DELIVERY_ORDER_OWNER_TYPE,
        now,
        generatedOnly: true,
      });
      if (deliveryOrderId === undefined) return undefined;
      const scope = { tenantId: o.tenantId, organizationId: o.organizationId };
      const [order] = await tx
        .select({ id: deliveryOrders.id })
        .from(deliveryOrders)
        .where(scoped(scope).where(deliveryOrders, eq(deliveryOrders.id, deliveryOrderId)))
        .limit(1);
      return order === undefined ? undefined : { ...scope, deliveryOrderId: order.id };
    },

    discardUnfilled(tx, c, documentId, now) {
      return discardUnfilledDocument(tx, noteOwnerOf(c, c.deliveryOrderId), documentId, now);
    },

    recordFailure(tx, c, kind, now) {
      return recordRenderFailure(tx, noteOwnerOf(c, c.deliveryOrderId), kind, now);
    },

    clearFailure(tx, c) {
      return clearRenderFailure(tx, noteOwnerOf(c, c.deliveryOrderId));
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
