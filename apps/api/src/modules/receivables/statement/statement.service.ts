// StatementService (P7 C26): reads a customer's receivable open items for a period and renders the statement PDF for
// staff and for the customer portal. Nothing is stored (CH-26). The portal route carries no customer id: it always
// uses the caller's own party, in the default entity only.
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

import { AuthzService } from '../../../platform/authz/authz.service';
import { AuditService } from '../../../platform/audit/audit.service';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withTx, type Actor, type TxScope, READ_ONLY } from '../../../platform/db/tx';
import { readSetting } from '../../../platform/settings/settings.service';
import { reversalSourceId } from '../../payments/payments.service';
import { assertCustomerCaller } from '../../portal/portal.caller';
import { RECEIVABLES_CLOCK } from '../receivables.service';
import { kathmanduDay } from '../receivables.rules';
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

  /** The statement's figures for a customer and period, read only. 404 for an unknown customer of this tenant. */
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
    if (party === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Customer not found' });
    }

    const [customer] = await tx
      .select({ legalName: customers.legalName })
      .from(customers)
      .where(
        and(eq(customers.tenantId, scope.tenantId), eq(customers.id, input.customerPartyId)),
      )
      .limit(1);
    const [organization] = await tx
      .select({ legalName: organizations.legalName })
      .from(organizations)
      .where(
        and(
          eq(organizations.tenantId, scope.tenantId),
          eq(organizations.id, scope.organizationId),
        ),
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

    // A payment reversal's debit item has no number of its own: it prints the reversed payment's number.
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
    const reversed = new Map(paymentRows.map((payment) => [reversalSourceId(payment.id), payment.number]));

    const items: StatementItem[] = rows.map((row) => ({
      currency: row.currency,
      direction: row.direction,
      sourceType: receivableSource(row.sourceType),
      number: numberOf(row, reversed),
      amount: row.amount,
      documentDate: row.documentDate,
      dueDate: row.dueDate,
    }));

    return {
      companyName: organization?.legalName ?? '',
      customerName: customer?.legalName ?? party.name,
      from: input.from,
      to: input.to,
      generatedOn: kathmanduDay(this.clock()),
      sections: buildStatementSections(items, input.from),
    };
  }

  /** The statement PDF. 503 when no renderer is configured or the render fails. */
  async render(
    tx: DbTransaction,
    scope: TxScope,
    input: { customerPartyId: string; from: string; to: string },
  ): Promise<Buffer> {
    const pdf = this.pdf;
    if (pdf === null) throw unavailable();
    const data = await this.read(tx, scope, input);
    const html = renderStatementHtml(data);
    try {
      return await pdf.htmlToPdf(html);
    } catch {
      throw unavailable();
    }
  }

  /** The staff download: `ar.read` on the customer, then the PDF, then one audit row. */
  async staffPdf(
    scope: TxScope,
    actor: Actor,
    customerPartyId: string,
    query: StatementQuery,
  ): Promise<Buffer> {
    this.authz.assert('ar.read', {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      customerPartyId,
    });
    return withTx(this.db, scope, actor, async (tx) => {
      const buffer = await this.render(tx, scope, {
        customerPartyId,
        from: query.from,
        to: query.to,
      });
      await this.audit.record(tx, {
        action: 'customer.statement_downloaded',
        entityType: 'customers',
        entityId: customerPartyId,
        after: { from: query.from, to: query.to, via: 'staff' },
      });
      return buffer;
    });
  }

  /** The portal download: the caller's own party, only in the default entity and while the switch is on. */
  async portalPdf(caller: Principal, actor: Actor, query: StatementQuery): Promise<Buffer> {
    assertCustomerCaller(caller);
    const scope: TxScope = { tenantId: caller.tenantId, organizationId: caller.organizationId };
    const partyId = caller.partyId as string;
    return withTx(this.db, scope, actor, async (tx) => {
      await this.assertPortalOpen(tx, scope);
      const buffer = await this.render(tx, scope, {
        customerPartyId: partyId,
        from: query.from,
        to: query.to,
      });
      await this.audit.record(tx, {
        action: 'customer.statement_downloaded',
        entityType: 'customers',
        entityId: partyId,
        after: { from: query.from, to: query.to, via: 'portal' },
      });
      return buffer;
    });
  }

  /** Whether the portal offers the statement to this caller: default entity, and the switch on. */
  async portalStatus(caller: Principal, actor: Actor): Promise<PortalStatementStatus> {
    assertCustomerCaller(caller);
    const scope: TxScope = { tenantId: caller.tenantId, organizationId: caller.organizationId };
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => ({ enabled: await this.portalOffered(tx, scope) }),
      READ_ONLY,
    );
  }

  // -------------------------------------------------------------------------------------- internals

  /** 404 unless the acting entity is the default one and `outbound.customer_statement` is on. */
  private async assertPortalOpen(tx: DbTransaction, scope: TxScope): Promise<void> {
    if (!(await this.portalOffered(tx, scope))) {
      throw new NotFoundException({ code: 'not_found', message: 'Not found' });
    }
  }

  private async portalOffered(tx: DbTransaction, scope: TxScope): Promise<boolean> {
    const [organization] = await tx
      .select({ isDefault: organizations.isDefault })
      .from(organizations)
      .where(
        and(
          eq(organizations.tenantId, scope.tenantId),
          eq(organizations.id, scope.organizationId),
        ),
      )
      .limit(1);
    if (organization?.isDefault !== true) return false;
    const setting = await readSetting(tx, scope, 'outbound.customer_statement');
    return setting.value === true;
  }
}

function unavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'statement_pdf_unavailable',
    message: COMMERCIAL_ERROR_CODES.statement_pdf_unavailable.message,
  });
}

/** The four source types a receivable item can have; anything else means the query stopped filtering by side. */
function receivableSource(sourceType: string): StatementItem['sourceType'] {
  switch (sourceType) {
    case 'tax_invoice':
    case 'debit_note':
    case 'credit_note':
    case 'payment':
      return sourceType;
    default:
      throw new Error(`statement read returned a non-receivable source type: ${sourceType}`);
  }
}

/** The document number a statement line prints: the invoice's, the payment's, or the reversed payment's. */
function numberOf(
  row: {
    sourceType: StatementItem['sourceType'];
    direction: StatementItem['direction'];
    sourceId: string;
    invoiceNumber: string | null;
    paymentNumber: string | null;
  },
  reversed: ReadonlyMap<string, string | null>,
): string | null {
  if (row.sourceType !== 'payment') return row.invoiceNumber;
  return row.direction === 'credit'
    ? row.paymentNumber
    : (reversed.get(row.sourceId) ?? null);
}
