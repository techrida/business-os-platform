// Pure rules of quote requests (0984): mapping rows to the portal and staff shapes, and deciding what a portal
// submission may contain. The portal never sends a rate: database items snapshot the active catalogue price
// server-side, and custom items carry none.
import type {
  PortalQuoteRequest,
  PortalQuoteRequestCatalogItem,
  PortalQuoteRequestLineInput,
  PortalQuoteRequestStatus,
  QuoteRequestDetail,
  QuoteRequestListItem,
  QuoteRequestStatus,
} from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';

import type { SellableCatalogItem } from '../client-catalog/catalog-items';

export const QUOTE_REQUEST_SERIES = 'RQ';
export const QUOTE_REQUEST_AUDIT_ENTITY = 'quote_requests';

/** The entity's quote request number series (RQ-2082/83-00001), separate from procurement's RFQ. */
export interface ResolvedQuoteRequestLine {
  lineOrder: number;
  catalogItemId: string | null;
  itemName: string;
  quantity: string;
  unitPrice: string | null;
  notes: string | null;
}

export interface QuoteRequestLineRecord {
  id: string;
  lineOrder: number;
  catalogItemId: string | null;
  itemName: string;
  quantity: string;
  unitPrice: string | null;
  notes: string | null;
}

export interface QuoteRequestRowRecord {
  id: string;
  tenantId: string;
  organizationId: string;
  customerId: string;
  requestNumber: string;
  status: QuoteRequestStatus;
  notes: string | null;
  currencyCode: string;
  convertedQuotationId: string | null;
  requestedByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface QuoteRequestListRecord extends QuoteRequestRowRecord {
  customerName: string;
  lineCount: number;
}

export interface QuoteRequestWithLines extends QuoteRequestRowRecord {
  customerName: string;
  lines: QuoteRequestLineRecord[];
}

export interface PortalQuoteRequestRecord extends QuoteRequestRowRecord {
  lines: QuoteRequestLineRecord[];
}

/** Never exposes an HS code, a standard cost or any other internal item field. */
export const toPortalCatalogItem = (item: SellableCatalogItem): PortalQuoteRequestCatalogItem => ({
  id: item.id,
  code: item.code,
  name: item.name,
  unitName: item.unitName,
  unitPrice: item.unitPrice,
  currencyCode: item.currencyCode,
});

export const toPortalStatus = (status: QuoteRequestStatus): PortalQuoteRequestStatus =>
  status === 'converted' ? 'quoted' : 'requested';

export const toPortalQuoteRequest = (record: PortalQuoteRequestRecord): PortalQuoteRequest => ({
  id: record.id,
  requestNumber: record.requestNumber,
  status: toPortalStatus(record.status),
  notes: record.notes,
  currencyCode: record.currencyCode as PortalQuoteRequest['currencyCode'],
  createdAt: record.createdAt.toISOString(),
  lines: record.lines.map((line) => ({
    id: line.id,
    catalogItemId: line.catalogItemId,
    itemName: line.itemName,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    notes: line.notes,
  })),
});

export const toQuoteRequestListItem = (record: QuoteRequestListRecord): QuoteRequestListItem => ({
  id: record.id,
  requestNumber: record.requestNumber,
  customerId: record.customerId,
  customerName: record.customerName,
  status: record.status,
  notes: record.notes,
  currencyCode: record.currencyCode as QuoteRequestListItem['currencyCode'],
  convertedQuotationId: record.convertedQuotationId,
  lineCount: record.lineCount,
  createdAt: record.createdAt.toISOString(),
});

export const toQuoteRequestDetail = (record: QuoteRequestWithLines): QuoteRequestDetail => ({
  id: record.id,
  requestNumber: record.requestNumber,
  customerId: record.customerId,
  customerName: record.customerName,
  status: record.status,
  notes: record.notes,
  currencyCode: record.currencyCode as QuoteRequestDetail['currencyCode'],
  convertedQuotationId: record.convertedQuotationId,
  lineCount: record.lines.length,
  createdAt: record.createdAt.toISOString(),
  lines: record.lines.map((line) => ({
    id: line.id,
    lineOrder: line.lineOrder,
    catalogItemId: line.catalogItemId,
    itemName: line.itemName,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    notes: line.notes,
  })),
});

/** Validated, server-priced lines for a portal request. Refuses a quantity <= 0, a blank name or an unseen item. */
export function resolveQuoteRequestLines(
  input: readonly PortalQuoteRequestLineInput[],
  visible: ReadonlyMap<string, SellableCatalogItem>,
): ResolvedQuoteRequestLine[] {
  if (input.length === 0) {
    throw new BadRequestException({
      code: 'bad_request',
      message: 'Add at least one item to the quote request',
    });
  }
  return input.map((line, index) => {
    const itemName = line.itemName.trim();
    if (itemName === '') {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'Each line needs an item name',
        details: { lineOrder: String(index + 1) },
      });
    }
    if (!new Dec(line.quantity).gt(0)) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'Each line needs a quantity above zero',
        details: { lineOrder: String(index + 1) },
      });
    }
    const notes =
      line.notes === undefined || line.notes === null
        ? null
        : line.notes.trim() === ''
          ? null
          : line.notes.trim();
    if (line.catalogItemId != null) {
      const item = visible.get(line.catalogItemId);
      if (item === undefined) {
        throw new UnprocessableEntityException({
          code: 'catalog_item_not_visible',
          message: 'One of the items is not available in your catalogue',
          details: { lineOrder: String(index + 1) },
        });
      }
      return {
        lineOrder: index + 1,
        catalogItemId: item.id,
        itemName: item.name,
        quantity: line.quantity,
        unitPrice: item.unitPrice,
        notes,
      };
    }
    return {
      lineOrder: index + 1,
      catalogItemId: null,
      itemName,
      quantity: line.quantity,
      unitPrice: null,
      notes,
    };
  });
}
