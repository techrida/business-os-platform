import { openingItemImports } from '@bos/db';
import {
  OPENING_ITEM_CSV_COLUMNS,
  OPENING_IMPORT_EXPIRY_DAYS,
  OpeningItemImportDtoSchema,
  OpeningItemRowSchema,
  PositiveDecimalString,
  RateString,
  type OpeningItemImportDto,
  type OpeningItemRow,
} from '@bos/contracts';
import { Dec, moneyToString, parseMoney, toNpr } from '@bos/money-rules';
import { z } from 'zod';

import { startsLikeFormula } from '../../party-imports/party-import.rules';

export interface OpeningParty {
  id: string;
  roles: readonly ('customer' | 'vendor')[];
}

export type OpeningItemImportRow = typeof openingItemImports.$inferSelect;

export function openingRowKey(row: {
  side: string;
  partyId: string | null;
  documentNumber: string;
}): string {
  return `${row.side}:${row.partyId ?? '-'}:${row.documentNumber.trim().toLowerCase()}`;
}

export function checkOpeningRows(
  records: readonly string[][],
  ctx: {
    booksStartDate: string;
    parties: ReadonlyMap<string, OpeningParty>;
    committedKeys: ReadonlySet<string>;
    newId: () => string;
  },
): OpeningItemRow[] {
  const seen = new Map<string, number>();

  return records.map((record, index) => {
    const cell = (column: (typeof OPENING_ITEM_CSV_COLUMNS)[number]): string =>
      (record[OPENING_ITEM_CSV_COLUMNS.indexOf(column)] ?? '').trim();
    const line = index + 2;
    const sideCell = cell('side');
    const side = sideCell === 'payable' ? 'payable' : 'receivable';
    const partyCode = cell('party_code');
    const documentNumber = cell('document_number');
    const documentDate = cell('document_date');
    const dueDateCell = cell('due_date');
    const currencyCell = cell('currency');
    const amount = cell('amount');
    const fxRateCell = cell('fx_rate');
    const errors: string[] = [];

    if (startsLikeFormula(partyCode) || startsLikeFormula(documentNumber)) {
      errors.push('A cell starts like a spreadsheet formula');
    }

    const validSide = sideCell === 'receivable' || sideCell === 'payable';
    if (!validSide) errors.push('side must be receivable or payable');

    let partyId: string | null = null;
    if (!partyCode) {
      errors.push('party_code is empty');
    } else {
      const party = ctx.parties.get(partyCode);
      const expectedRole = side === 'receivable' ? 'customer' : 'vendor';
      if (!party) {
        errors.push(`No customer or vendor has the code ${partyCode}`);
      } else if (validSide && !party.roles.includes(expectedRole)) {
        errors.push(`${partyCode} is not a ${expectedRole}`);
      } else if (validSide) {
        partyId = party.id;
      }
    }

    if (!documentNumber || documentNumber.length > 80) {
      errors.push('document_number must hold 1 to 80 characters');
    }

    const documentDateResult = z.iso.date().safeParse(documentDate);
    if (!documentDateResult.success) {
      errors.push('document_date must be a date like 2026-07-16');
    } else if (documentDate >= ctx.booksStartDate) {
      errors.push(`document_date must be before the books start date ${ctx.booksStartDate}`);
    }

    const dueDate = dueDateCell || null;
    if (dueDateCell) {
      const dueDateResult = z.iso.date().safeParse(dueDateCell);
      if (!dueDateResult.success) {
        errors.push('due_date must be empty or a date');
      } else if (documentDateResult.success && dueDateCell < documentDate) {
        errors.push('due_date cannot be before document_date');
      }
    }

    const currencyIsValid =
      currencyCell === 'NPR' || currencyCell === 'INR' || currencyCell === 'USD';
    if (!currencyIsValid) errors.push('currency must be NPR, INR or USD');

    const amountIsValid = PositiveDecimalString.safeParse(amount).success;
    if (!amountIsValid) errors.push('amount must be above zero with at most 2 decimals');

    let rateIsValid = false;
    if (currencyCell === 'NPR') {
      if (fxRateCell) {
        try {
          rateIsValid = new Dec(fxRateCell).eq(1);
        } catch {
          rateIsValid = false;
        }
        if (!rateIsValid) errors.push('fx_rate must be empty or 1 for NPR');
      } else {
        rateIsValid = true;
      }
    } else if (currencyCell === 'INR' || currencyCell === 'USD') {
      rateIsValid = RateString.safeParse(fxRateCell).success && new Dec(fxRateCell).gt(0);
      if (!rateIsValid) errors.push('fx_rate is needed for INR and USD');
    }

    const amountNpr =
      currencyIsValid && amountIsValid && rateIsValid
        ? moneyToString(
            toNpr(parseMoney(amount), currencyCell, currencyCell === 'NPR' ? '1' : fxRateCell),
          )
        : null;
    const fxRate = currencyCell === 'NPR' ? '1' : fxRateCell || null;

    let status: OpeningItemRow['status'] = errors.length > 0 ? 'error' : 'valid';
    if (status === 'valid') {
      const key = openingRowKey({ side, partyId, documentNumber });
      if (ctx.committedKeys.has(key)) {
        status = 'duplicate';
        errors.push('Already imported');
      } else {
        const earlierLine = seen.get(key);
        if (earlierLine !== undefined) {
          status = 'duplicate';
          errors.push(`Also on line ${earlierLine}`);
        } else {
          seen.set(key, line);
        }
      }
    }

    return {
      line,
      itemId: ctx.newId(),
      side,
      partyCode,
      partyId,
      documentNumber,
      documentDate,
      dueDate,
      currency: currencyCell,
      amount,
      fxRate,
      amountNpr,
      status,
      errors,
    };
  });
}

export function countOpeningRows(rows: readonly OpeningItemRow[]): {
  rowCount: number;
  validCount: number;
  errorCount: number;
} {
  const rowCount = rows.length;
  const validCount = rows.filter((row) => row.status === 'valid').length;
  return { rowCount, validCount, errorCount: rowCount - validCount };
}

export function isExpired(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() > OPENING_IMPORT_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
}

export function openAtStart(amount: string, allocatedBefore: string): Dec {
  return parseMoney(amount).minus(parseMoney(allocatedBefore));
}

export function openAtStartNpr(
  item: { amount: string; currency: 'NPR' | 'INR' | 'USD'; fxRate: string },
  allocatedBefore: string,
): Dec {
  const open = openAtStart(item.amount, allocatedBefore);
  return open.gt(0) ? toNpr(open, item.currency, item.fxRate) : new Dec(0);
}

export function openingCarryKey(
  side: 'receivable' | 'payable',
  direction: 'debit' | 'credit',
):
  'opening_receivable' | 'opening_customer_advance' | 'opening_payable' | 'opening_vendor_advance' {
  if (side === 'receivable') {
    return direction === 'debit' ? 'opening_receivable' : 'opening_customer_advance';
  }
  return direction === 'credit' ? 'opening_payable' : 'opening_vendor_advance';
}

export function openingImportDto(row: OpeningItemImportRow): OpeningItemImportDto {
  return OpeningItemImportDtoSchema.parse({
    id: row.id,
    status: row.status,
    fileName: row.fileName,
    rowCount: row.rowCount,
    validCount: row.validCount,
    errorCount: row.errorCount,
    rows: z.array(OpeningItemRowSchema).parse(row.rows),
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    committedBy: row.committedBy,
    committedAt: row.committedAt?.toISOString() ?? null,
  });
}

export type { OpeningItemRow };
