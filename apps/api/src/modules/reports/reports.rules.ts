// Pure rules of the reports hub: error makers, which entries a caller may see, and per-currency chart series.
import type { ReportListItem, ReportSeries } from '@bos/contracts';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';

import type { Principal } from '../../platform/authz/principal';
import type { ReportDefinition } from './report-definition';
import type { ReportLink } from './report-link';

export interface ReportGroup {
  key: string;
  heading: string;
  order: number;
}

export const reportNotFound = () =>
  new NotFoundException({ code: 'report_not_found', message: 'Report not found' });

export const invalidGroupBy = (allowed: readonly string[]) =>
  new BadRequestException({
    code: 'invalid_group_by',
    message: 'This report cannot be grouped that way.',
    details: { allowed },
  });

export const forbidden = () =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: 'no_permission' });

/** The entries the caller may open, ordered by group order, then title. */
export function listItemsFor(
  _principal: Principal,
  _definitions: ReadonlyMap<string, ReportDefinition>,
  _links: ReadonlyMap<string, ReportLink>,
  _groups: ReadonlyMap<string, ReportGroup>,
): ReportListItem[] {
  throw new Error('not implemented');
}

/** One series per currency, in first-seen order. Amounts of two currencies are never added together. */
export function seriesByCurrency<R extends { currency: string }>(
  _rows: readonly R[],
  _x: (row: R) => string,
  _y: (row: R) => string,
  _href: (row: R) => string | null,
): ReportSeries[] {
  throw new Error('not implemented');
}
