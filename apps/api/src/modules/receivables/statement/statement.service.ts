import {
  COMMERCIAL_ERROR_CODES,
  type PortalStatementStatus,
  type StatementQuery,
} from '@bos/contracts';
import { customers, invoices, openItems, organizations, parties, payments } from '@bos/db';
import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, asc, eq, lte } from 'drizzle-orm';
import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withTx, READ_ONLY, type Actor, type TxScope } from '../../../platform/db/tx';
import { readSetting } from '../../../platform/settings/settings.service';
import { reversalSourceId } from '../../payments/payments.service';
import { assertCustomerCaller } from '../../portal/portal.caller';
import { kathmanduDay } from '../receivables.rules';
import { RECEIVABLES_CLOCK } from '../receivables.service';
import { buildStatementSections, type StatementData, type StatementItem } from './statement-build';
import { renderStatementHtml } from './statement-html';
import { STATEMENT_PDF, type StatementPdf } from './statement-pdf';
@Injectable()
export class StatementService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    @Inject(STATEMENT_PDF) private readonly pdf: StatementPdf | null,
    @Optional() @Inject(RECEIVABLES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async read(
    tx: DbTransaction,
    scope: TxScope,
    input: { customerPartyId: string; from: string; to: string },
  ): Promise<StatementData> {
    const [party] = await tx
      .select({ id: parties.id, name: parties.name })
      .from(parties)
      .where(
        and(
          eq(parties.tenantId, scope.tenantId),
          eq(parties.id, input.customerPartyId),
          eq(parties.kind, 'customer'),
        ),
      )
      .limit(1);
    if (!party) throw new NotFoundException({ code: 'not_found', message: 'Customer not found' });
    const [customer] = await tx
      .select({ name: customers.legalName })
      .from(customers)
      .where(and(eq(customers.tenantId, scope.tenantId), eq(customers.id, party.id)))
      .limit(1);
    const [company] = await tx
      .select({ name: organizations.legalName })
      .from(organizations)
      .where(
        and(eq(organizations.tenantId, scope.tenantId), eq(organizations.id, scope.organizationId)),
      )
      .limit(1);
    const rows = await tx
      .select({
        currency: openItems.currency,
        direction: openItems.direction,
        sourceType: openItems.sourceType,
        sourceId: openItems.sourceId,
        amount: openItems.amount,
        documentDate: openItems.documentDate,
        dueDate: openItems.dueDate,
        invoiceNumber: invoices.number,
        paymentNumber: payments.number,
      })
      .from(openItems)
      .leftJoin(
        invoices,
        and(
          eq(invoices.tenantId, openItems.tenantId),
          eq(invoices.organizationId, openItems.organizationId),
          eq(invoices.id, openItems.sourceId),
        ),
      )
      .leftJoin(
        payments,
        and(
          eq(payments.tenantId, openItems.tenantId),
          eq(payments.organizationId, openItems.organizationId),
          eq(payments.id, openItems.sourceId),
        ),
      )
      .where(
        and(
          eq(openItems.tenantId, scope.tenantId),
          eq(openItems.organizationId, scope.organizationId),
          eq(openItems.side, 'receivable'),
          eq(openItems.customerPartyId, input.customerPartyId),
          lte(openItems.documentDate, input.to),
        ),
      )
      .orderBy(
        asc(openItems.currency),
        asc(openItems.documentDate),
        asc(openItems.createdAt),
        asc(openItems.id),
      );
    const paymentRows = await tx
      .select({ id: payments.id, number: payments.number })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, scope.tenantId),
          eq(payments.organizationId, scope.organizationId),
          eq(payments.customerPartyId, input.customerPartyId),
        ),
      );
    const reversed = new Map(paymentRows.map((p) => [reversalSourceId(p.id), p.number]));
    const items: StatementItem[] = rows.map((row) => {
      // The database's receivable-side CHECK restricts these to the four customer source types.
      if (
        row.sourceType !== 'tax_invoice' &&
        row.sourceType !== 'debit_note' &&
        row.sourceType !== 'credit_note' &&
        row.sourceType !== 'payment'
      )
        throw new Error('Invalid receivable source type');
      return {
        ...row,
        sourceType: row.sourceType,
        number:
          row.sourceType === 'payment'
            ? row.direction === 'credit'
              ? row.paymentNumber
              : (reversed.get(row.sourceId) ?? null)
            : row.invoiceNumber,
      };
    });
    return {
      companyName: company?.name ?? '',
      customerName: customer?.name ?? party.name,
      from: input.from,
      to: input.to,
      generatedOn: kathmanduDay(this.clock()),
      sections: buildStatementSections(items, input.from),
    };
  }

  /** Rendering happens after the snapshot transaction has released its connection and locks. */
  async render(data: StatementData): Promise<Buffer> {
    if (this.pdf === null) throw this.unavailable();
    try {
      return await this.pdf.htmlToPdf(renderStatementHtml(data));
    } catch {
      throw this.unavailable();
    }
  }

  async staffPdf(
    scope: TxScope,
    actor: Actor,
    customerPartyId: string,
    query: StatementQuery,
  ): Promise<Buffer> {
    this.authz.assert('ar.read', { ...scope, customerPartyId });
    const data = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.read(tx, scope, { customerPartyId, ...query }),
      READ_ONLY,
    );
    const buffer = await this.render(data);
    // READ_ONLY defers the audit lock until audit.append; it does not make SQL read-only.
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.audit.record(tx, {
          action: 'customer.statement_downloaded',
          entityType: 'customers',
          entityId: customerPartyId,
          after: { ...query, via: 'staff' },
        });
      },
      READ_ONLY,
    );
    return buffer;
  }

  async portalPdf(caller: Principal, actor: Actor, query: StatementQuery): Promise<Buffer> {
    assertCustomerCaller(caller);
    const scope = { tenantId: caller.tenantId, organizationId: caller.organizationId };
    const customerPartyId = caller.partyId as string;
    const data = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        await this.assertPortalOpen(tx, scope);
        return await this.read(tx, scope, { customerPartyId, ...query });
      },
      READ_ONLY,
    );
    const buffer = await this.render(data);
    await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        // audit.append serializes with setting writes. A closed gate rolls this audit back too.
        await this.audit.record(tx, {
          action: 'customer.statement_downloaded',
          entityType: 'customers',
          entityId: customerPartyId,
          after: { ...query, via: 'portal' },
        });
        await this.assertPortalOpen(tx, scope);
      },
      READ_ONLY,
    );
    return buffer;
  }

  async portalStatus(caller: Principal, actor: Actor): Promise<PortalStatementStatus> {
    assertCustomerCaller(caller);
    const scope = { tenantId: caller.tenantId, organizationId: caller.organizationId };
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => ({ enabled: await this.portalOpen(tx, scope) }),
      READ_ONLY,
    );
  }

  private async portalOpen(tx: DbTransaction, scope: TxScope): Promise<boolean> {
    const [entity] = await tx
      .select({ isDefault: organizations.isDefault })
      .from(organizations)
      .where(
        and(eq(organizations.tenantId, scope.tenantId), eq(organizations.id, scope.organizationId)),
      )
      .limit(1);
    return (
      entity?.isDefault === true &&
      (await readSetting(tx, scope, 'outbound.customer_statement')).value === true
    );
  }
  private async assertPortalOpen(tx: DbTransaction, scope: TxScope): Promise<void> {
    if (!(await this.portalOpen(tx, scope)))
      throw new NotFoundException({ code: 'not_found', message: 'Not found' });
  }
  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      code: 'statement_pdf_unavailable',
      message: COMMERCIAL_ERROR_CODES.statement_pdf_unavailable.message,
    });
  }
}
