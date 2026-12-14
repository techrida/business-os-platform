// Routes for the audit trail. Serves three NFRs: "authorization is deny-by-default" (the reads name audit.read, the
// export audit.export), "the trail is tamper-evident" (verify recomputes the hash chain on demand) and "an export is
// logged" (every export leaves an audit_exports row and an audit.export event before its CSV leaves).
// Every route reads the caller's own tenant from ctx(); a tenant id is never taken from the request. Every row a route
// returns passes through visibleAuditEvents (the People and cost deny filters), with the approval types the service
// read in the same transaction as the rows.
import {
  type AuditActionsDto,
  AuditCursorSchema,
  type AuditEventDto,
  AuditExportRequestSchema,
  AuditHistoryQuerySchema,
  type AuditPageDto,
  ChainVerifyDtoSchema,
} from '@bos/contracts';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';

import { Can } from '../authz/decorators';
import { principal } from '../authz/principal';
import { DB, type Db } from '../db/db.module';
import { READ_ONLY, requestTx, withTx } from '../db/tx';
import { ctx, currentPrincipal } from '../tenancy/request-context';
import {
  AuditNewestFirstTooLargeError,
  AuditService,
  AuditVerifyTooSlowError,
  decodeAuditCursor,
} from './audit.service';
import { visibleAuditEvents } from './audit-visibility';
import {
  type DocumentAuditVisibility,
  isDocumentAuditEvent,
  loadDocumentAuditVisibility,
  NO_DOCUMENT_AUDIT_VISIBILITY,
} from './people-audit-documents';
import { loadPeopleAuditReach } from './people-audit-reach';
import {
  needsPeopleAuditReach,
  NO_PEOPLE_AUDIT_REACH,
  type PeopleAuditReach,
} from './people-redaction';

/** `?entityId=` (an empty value) means "not given", the same as leaving the parameter out. */
const optional = <S extends z.ZodType>(schema: S) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const isoInstant = z.iso.datetime({ offset: true }).transform((s) => new Date(s));

const ListQuery = z
  .object({
    entityType: optional(z.string().min(1).max(200)),
    entityId: optional(z.string().min(1).max(200)),
    actorId: optional(z.string().min(1).max(200)),
    action: optional(z.string().min(1).max(200)),
    from: optional(isoInstant),
    to: optional(isoInstant),
    // A bigint id as a string. 18 digits always fit a Postgres bigint (19 could overflow into a 500).
    afterId: optional(z.string().regex(/^\d{1,18}$/)),
    // The nextCursor of the previous newest-first page (R-39); opaque, never built by the caller.
    cursor: optional(AuditCursorSchema),
    // audit.read_events clamps to 1..500 as well; refusing here tells the caller instead of silently trimming.
    limit: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.coerce.number().int().min(1).max(500).default(50),
    ),
    // `desc` returns the newest `limit` events, newest first. Left out it is `asc`, the forward-paging order.
    order: optional(z.enum(['asc', 'desc'])),
  })
  // afterId pages forward only; the cursor pages back only.
  .refine((q) => !(q.order === 'desc' && q.afterId !== undefined), {
    path: ['afterId'],
    message: 'afterId cannot be combined with order=desc',
  })
  .refine((q) => !(q.cursor !== undefined && q.order !== 'desc'), {
    path: ['cursor'],
    message: 'cursor needs order=desc',
  });

const VerifyQuery = z.object({ month: ChainVerifyDtoSchema.shape.month });

const EventIdParam = z.string().regex(/^\d{1,18}$/);

/** A plain object without its `''` values: the same "empty means not given" rule as `optional`. */
function dropEmpty(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== ''));
}

const HistoryQuery = z.preprocess(dropEmpty, AuditHistoryQuerySchema);

function parse<S extends z.ZodType>(schema: S, value: unknown, what: string): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
    throw new BadRequestException(`Invalid ${what}: ${fields.join(', ')}`);
  }
  return parsed.data;
}

/** The id inside a cursor, as the service's `beforeId`; a cursor this API did not make is a 400. */
function cursorToBeforeId(cursor: string | undefined): { beforeId?: string } {
  if (cursor === undefined) return {};
  const id = decodeAuditCursor(cursor);
  if (id === null) throw new BadRequestException('Invalid query: cursor');
  return { beforeId: id };
}

@Controller('v1/audit')
export class AuditController {
  constructor(
    private readonly audit: AuditService,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** The caller's People reach (H04) and linked-document visibility (H07); no tx when neither can change the page. */
  private async readContext(
    events: readonly AuditEventDto[],
  ): Promise<{ reach: PeopleAuditReach; documentVisibility: DocumentAuditVisibility }> {
    const p = currentPrincipal();
    const needReach = needsPeopleAuditReach(p);
    const needDocs = events.some(isDocumentAuditEvent);
    if (!needReach && !needDocs) {
      return { reach: NO_PEOPLE_AUDIT_REACH, documentVisibility: NO_DOCUMENT_AUDIT_VISIBILITY };
    }
    const { scope, actor } = requestTx();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => ({
        reach: needReach ? await loadPeopleAuditReach(tx, scope, p) : NO_PEOPLE_AUDIT_REACH,
        documentVisibility: needDocs
          ? await loadDocumentAuditVisibility(tx, scope, p, events)
          : NO_DOCUMENT_AUDIT_VISIBILITY,
      }),
      READ_ONLY,
    );
  }

  @Get()
  @Can('audit.read')
  async list(@Query() query: unknown): Promise<AuditPageDto> {
    const q = parse(ListQuery, query, 'query');
    const { tenantId, organizationId } = ctx();
    const scope = { tenantId, organizationId };
    if (q.order === 'desc') {
      const { cursor, order: _order, ...filters } = q;
      // One bounded raw scan; the cursor comes from it before the filter, so a fully withheld page still leads on.
      const page = await this.audit.page(scope, { ...filters, ...cursorToBeforeId(cursor) });
      const { reach, documentVisibility } = await this.readContext(page.items);
      return {
        items: visibleAuditEvents(
          currentPrincipal(),
          page.items,
          page.approvalTypes,
          reach,
          documentVisibility,
        ),
        nextCursor: page.nextCursor,
      };
    }
    const { items, approvalTypes } = await this.audit
      .listWithApprovalTypes(scope, q)
      .catch((err: unknown) => {
        // Too many matches to find the newest: the caller narrows the filter, it is not a server fault.
        if (err instanceof AuditNewestFirstTooLargeError)
          throw new BadRequestException(err.message);
        throw err;
      });
    const { reach, documentVisibility } = await this.readContext(items);
    return {
      items: visibleAuditEvents(
        currentPrincipal(),
        items,
        approvalTypes,
        reach,
        documentVisibility,
      ),
      nextCursor: null,
    };
  }

  /** One event; a missing, foreign or withheld one is the same 404. */
  @Get('events/:id')
  @Can('audit.read')
  async event(@Param('id') id: string): Promise<AuditEventDto> {
    if (!EventIdParam.safeParse(id).success) throw new BadRequestException('Invalid id');
    const { tenantId, organizationId } = ctx();
    const found = await this.audit.getEvent({ tenantId, organizationId }, id);
    if (found === null) throw new NotFoundException('Audit event not found');
    const { reach, documentVisibility } = await this.readContext([found.event]);
    const [visible] = visibleAuditEvents(
      currentPrincipal(),
      [found.event],
      found.approvalTypes,
      reach,
      documentVisibility,
    );
    if (visible === undefined) throw new NotFoundException('Audit event not found');
    return visible;
  }

  /** One record's events, newest first. */
  @Get('history')
  @Can('audit.read')
  async history(@Query() query: unknown): Promise<AuditPageDto> {
    const q = parse(HistoryQuery, query, 'query');
    const { tenantId, organizationId } = ctx();
    const page = await this.audit.page(
      { tenantId, organizationId },
      {
        entityType: q.entityType,
        entityId: q.entityId,
        limit: q.limit,
        ...cursorToBeforeId(q.cursor),
      },
    );
    const { reach, documentVisibility } = await this.readContext(page.items);
    return {
      items: visibleAuditEvents(
        currentPrincipal(),
        page.items,
        page.approvalTypes,
        reach,
        documentVisibility,
      ),
      nextCursor: page.nextCursor,
    };
  }

  /** Action names carry no row values, so no row filter applies. */
  @Get('actions')
  @Can('audit.read')
  async actions(): Promise<AuditActionsDto> {
    const { tenantId, organizationId } = ctx();
    return { actions: await this.audit.listActions({ tenantId, organizationId }) };
  }

  /**
   * The CSV of up to 50,000 visible events, newest first. Built in memory and sent only after the transaction that
   * wrote its audit_exports row and audit.export event committed, so no CSV leaves unlogged.
   */
  @Post('exports')
  @HttpCode(200)
  @Can('audit.export')
  async export(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<string> {
    const request = parse(AuditExportRequestSchema, body ?? {}, 'body');
    const { scope, actor } = requestTx();
    const caller = principal();
    const chunks: string[] = [];
    // Lazy: the tenant lock is taken only by the insert at the end, not held while the rows are read.
    const result = await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        this.audit.exportCsv(tx, scope, request, caller, (chunk) => {
          chunks.push(chunk);
        }),
      { audit: 'lazy' },
    );
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="audit-log.csv"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    });
    if (result.truncated) res.set('X-BOS-Export-Truncated', 'true');
    return chunks.join('');
  }

  /** Always the caller's own tenant: there is no tenant parameter to tamper with. */
  @Get('verify')
  @Can('audit.read')
  async verify(@Query() query: unknown) {
    const { month } = parse(VerifyQuery, query, 'query');
    return this.audit.verifyChain(ctx().tenantId, month).catch((err: unknown) => {
      // The check was cancelled by its own limit: an honest 503 without Retry-After, since retrying cannot help.
      if (err instanceof AuditVerifyTooSlowError)
        throw new ServiceUnavailableException(err.message);
      throw err;
    });
  }
}
