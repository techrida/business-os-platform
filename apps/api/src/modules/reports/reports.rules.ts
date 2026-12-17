// Pure rules of the reports hub: error makers, which entries a caller may see, and per-currency chart series.
import type { Currency, ReportListItem, ReportSeries, ReportTileValue } from '@bos/contracts';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';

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

export function billingReach(
  principal: Principal,
  permission: 'invoice.read' | 'payment.read',
): SQL | undefined {
  return principal.grants.get(permission) === 'all' ? undefined : sql`false`;
}

/** The entries the caller may open, ordered by group order, then title. */
export function listItemsFor(
  principal: Principal,
  definitions: ReadonlyMap<string, ReportDefinition>,
  links: ReadonlyMap<string, ReportLink>,
  groups: ReadonlyMap<string, ReportGroup>,
): ReportListItem[] {
  if (principal.status !== 'active') return [];
  const entries = [
    ...[...definitions.values()].map((d) => ({ entry: d, href: null })),
    ...[...links.values()].map((l) => ({ entry: l, href: l.href })),
  ];
  const order = (group: string) => groups.get(group)?.order ?? 1000;
  return entries
    .filter(({ entry }) => principal.grants.has(entry.permission))
    .map(({ entry, href }) => ({
      key: entry.key,
      title: entry.title,
      definition: entry.definition,
      group: entry.group,
      groupHeading: groups.get(entry.group)?.heading ?? entry.group,
      canExport: href === null && principal.grants.has('reports.export'),
      href,
    }))
    .sort((a, b) => order(a.group) - order(b.group) || a.title.localeCompare(b.title));
}

/** One series per currency, in first-seen order. Amounts of two currencies are never added together. */
export function seriesByCurrency<R extends { currency: string }>(
  rows: readonly R[],
  x: (row: R) => string,
  y: (row: R) => string,
  href: (row: R) => string | null,
): ReportSeries[] {
  const byCurrency = new Map<string, R[]>();
  for (const row of rows) {
    const list = byCurrency.get(row.currency) ?? [];
    list.push(row);
    byCurrency.set(row.currency, list);
  }
  return [...byCurrency].map(([currency, list]) => ({
    key: currency,
    label: currency,
    // The base tables check the code against the currency list, so a row's code is a Currency.
    currency: currency as Currency,
    points: list.map((r) => ({ x: x(r), y: y(r), href: href(r) })),
  }));
}

export function monthStart(day: string): string {
  return `${day.slice(0, 7)}-01`;
}
/** The first day of the month n months before day, including year carry. */
export function monthsBack(day: string, n: number): string {
  const date = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1 - n, 1));
  return date.toISOString().slice(0, 10);
}
export function zeroIfEmpty(values: readonly ReportTileValue[]): ReportTileValue[] {
  return values.length === 0 ? [{ currency: null, value: '0' }] : [...values];
}
