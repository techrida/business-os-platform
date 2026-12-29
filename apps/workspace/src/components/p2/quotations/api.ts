import 'server-only';

import {
  MAX_QUOTATION_ROWS,
  QUOTATION_SORT_KEYS,
  type QuotationCompareDto,
  QuotationCompareDtoSchema,
  QUOTATION_STATUSES,
  type QuotationDetail,
  QuotationDetailSchema,
  type QuotationEvidenceDto,
  QuotationEvidenceDtoSchema,
  type QuotationListItem,
  QuotationListItemSchema,
  type QuotationSortKey,
  type QuotationSummary,
  QuotationSummarySchema,
  SORT_DIRECTIONS,
  type SortDirection,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/api';
import type { Session } from '@/lib/session';

import { lifecyclePaths } from './lifecycle-contract';

/**
 * Typed reads of the quotation endpoints, for the screens in this folder. Server-only: every call
 * carries the user's access token. Each response is parsed with the contract's schema, so an API
 * that drifts from the contract fails loudly (502) instead of rendering `undefined`. Writes belong
 * to the units that need them.
 */

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

async function read<T>(
  session: Session,
  path: string,
  schema: z.ZodType<T>,
): Promise<{ data: T; res: Response }> {
  const res = await apiFetch(session, path, { method: 'GET' });
  const body = await readBody(res);
  const label = `GET ${path.split('?')[0] ?? path}`;
  if (!res.ok) throw new ApiError(res.status, `${label} failed with ${res.status}`, body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    // 502: the upstream answered, but not with the shape the contract promises.
    throw new ApiError(502, `${label} returned an invalid body`, parsed.error.issues);
  }
  return { data: parsed.data, res };
}

async function get<T>(session: Session, path: string, schema: z.ZodType<T>): Promise<T> {
  return (await read(session, path, schema)).data;
}

/** One path segment from a caller-supplied id: encoded, so `../` can never climb out of the route. */
const seg = (id: string): string => encodeURIComponent(id);

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The most values one repeated filter carries; the API refuses more. */
const MAX_FILTER_VALUES = 20;

type Many<T> = T | readonly T[];

/**
 * The list's query as callers write it: a filter takes one value or several. Typed here rather than
 * with `z.input` of the contract schema, which types the repeatable fields as `unknown`.
 */
export interface QuotationListFilter {
  /** Contract statuses; anything else is dropped before the call (the URL is user-editable). */
  status?: Many<string> | undefined;
  customerId?: Many<string> | undefined;
  opportunityId?: string | undefined;
  q?: string | undefined;
  /** Only quotations with no confirmed or completed sales order: the ones the confirm dialog can still confirm. */
  withoutConfirmedOrder?: boolean | undefined;
  /** Only quotations the caller may edit now (the rows whose `canEdit` would be true). */
  editable?: boolean | undefined;
  sort?: QuotationSortKey | undefined;
  dir?: SortDirection | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

/** The summary takes the list's filters except status and paging. */
export type QuotationSummaryFilter = Pick<
  QuotationListFilter,
  'customerId' | 'opportunityId' | 'q'
>;

/** Repeated `name=value` pairs, once each; values that are not valid are dropped, never sent. */
function repeated(
  name: string,
  raw: Many<string> | undefined,
  keep: (value: string) => boolean,
): [string, string][] {
  const list = raw === undefined ? [] : typeof raw === 'string' ? [raw] : [...raw];
  return [...new Set(list.filter(keep))].slice(0, MAX_FILTER_VALUES).map((v) => [name, v]);
}

function scopePairs(filter: QuotationSummaryFilter): [string, string][] {
  const pairs = repeated('customerId', filter.customerId, (v) => GUID.test(v));
  if (filter.opportunityId !== undefined && GUID.test(filter.opportunityId)) {
    pairs.push(['opportunityId', filter.opportunityId]);
  }
  const q = filter.q?.trim();
  if (q) pairs.push(['q', q]);
  return pairs;
}

function queryOf(pairs: [string, string][]): string {
  const query = new URLSearchParams();
  for (const [name, value] of pairs) query.append(name, value);
  const text = query.toString();
  return text === '' ? '' : `?${text}`;
}

function listPairs(filter: QuotationListFilter): [string, string][] {
  const pairs = [
    ...repeated('status', filter.status, (v) =>
      (QUOTATION_STATUSES as readonly string[]).includes(v),
    ),
    ...scopePairs(filter),
  ];
  if (filter.withoutConfirmedOrder) pairs.push(['withoutConfirmedOrder', 'true']);
  if (filter.editable) pairs.push(['editable', 'true']);
  const sort =
    filter.sort !== undefined && (QUOTATION_SORT_KEYS as readonly string[]).includes(filter.sort)
      ? filter.sort
      : undefined;
  if (sort !== undefined) {
    pairs.push(['sort', sort]);
    const dir =
      filter.dir !== undefined && (SORT_DIRECTIONS as readonly string[]).includes(filter.dir)
        ? filter.dir
        : undefined;
    if (dir !== undefined) pairs.push(['dir', dir]);
  }
  if (filter.limit !== undefined)
    pairs.push(['limit', String(Math.max(1, Math.floor(filter.limit)))]);
  if (filter.offset !== undefined) {
    pairs.push(['offset', String(Math.max(0, Math.floor(filter.offset)))]);
  }
  return pairs;
}

/**
 * `GET /v1/quotations`: a bare array of list rows. For callers that want the rows of a narrow filter
 * (a picker, one opportunity's quotations): the newest MAX_QUOTATION_ROWS unless the caller gives a
 * `limit`, since the API sends one page. The list screen uses `listQuotationsPage`. The API still limits
 * the rows to what the caller may read.
 */
export function listQuotations(
  session: Session,
  filter: QuotationListFilter = {},
): Promise<QuotationListItem[]> {
  return get(
    session,
    `/v1/quotations${queryOf(listPairs({ limit: MAX_QUOTATION_ROWS, ...filter }))}`,
    z.array(QuotationListItemSchema),
  );
}

/** A page's window is always explicit, so the page and the pager agree on its size. */
export type QuotationPageFilter = QuotationListFilter & { limit: number; offset: number };

/** One page of `GET /v1/quotations` with the number of all matches (the `X-Total-Count` header). */
export async function listQuotationsPage(
  session: Session,
  filter: QuotationPageFilter,
): Promise<{ items: QuotationListItem[]; total: number }> {
  const { data, res } = await read(
    session,
    `/v1/quotations${queryOf(listPairs(filter))}`,
    z.array(QuotationListItemSchema),
  );
  const header = res.headers.get('x-total-count');
  const total = header !== null && /^\d+$/.test(header) ? Number(header) : Number.NaN;
  // A missing or malformed count would silently render a wrong pager, so it fails like a contract drift.
  if (!Number.isSafeInteger(total)) {
    throw new ApiError(502, 'GET /v1/quotations returned no valid X-Total-Count', header);
  }
  return { items: data, total };
}

/**
 * The quotations of one opportunity the caller may edit now, asked of the server (`editable=true`) so newer
 * quotations it may not edit never push them off the page. Two rows and the count are all a resume decision needs.
 */
export function listEditableQuotations(
  session: Session,
  opportunityId: string,
): Promise<{ items: QuotationListItem[]; total: number }> {
  return listQuotationsPage(session, { opportunityId, editable: true, limit: 2, offset: 0 });
}

/**
 * `GET /v1/quotations/summary`: counts per current-version status for the same search, customers and
 * opportunity, whatever status is picked. Never sends status or paging (the API refuses them).
 */
export function getQuotationsSummary(
  session: Session,
  filter: QuotationSummaryFilter = {},
): Promise<QuotationSummary> {
  return get(
    session,
    `/v1/quotations/summary${queryOf(scopePairs(filter))}`,
    QuotationSummarySchema,
  );
}

/** `GET /v1/quotations/:id`: the parent, every version, the status history and the contacts. */
export function getQuotation(session: Session, id: string): Promise<QuotationDetail> {
  return get(session, `/v1/quotations/${seg(id)}`, QuotationDetailSchema);
}

/**
 * Where the evidence of an accepted version stands (F1-Q28), or null when the platform has none to show:
 * no acceptance, or out of scope (404). Any other failure (a body off the contract included) is null too,
 * so a failed read leaves out the evidence row instead of breaking the quotation page.
 */
export async function getEvidence(
  session: Session,
  quotationId: string,
  versionId: string,
): Promise<QuotationEvidenceDto | null> {
  try {
    return await get(
      session,
      lifecyclePaths.evidence(quotationId, versionId),
      QuotationEvidenceDtoSchema,
    );
  } catch {
    return null;
  }
}

/** What differs between two revisions, parsed with the shared response contract. */
export function compareQuotation(
  session: Session,
  id: string,
  from: string,
  to: string,
): Promise<QuotationCompareDto> {
  return get(
    session,
    `/v1/quotations/${seg(id)}/compare?${new URLSearchParams({ from, to }).toString()}`,
    QuotationCompareDtoSchema,
  );
}
