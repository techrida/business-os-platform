import type { QuotationDetail, QuotationVersionDto } from '@bos/contracts';

/**
 * The two revisions to compare: the ones `from` and `to` name when both are revisions of this quotation and differ,
 * else `to` = the current revision and `from` = the revision it replaced (`supersedesVersionId`), or the next lower
 * revision number when that is missing. null when the quotation has fewer than two revisions.
 */
export function pickRevisions(
  _detail: QuotationDetail,
  _from: string | undefined,
  _to: string | undefined,
): { from: QuotationVersionDto; to: QuotationVersionDto } | null {
  throw new Error('not implemented');
}

export default async function CompareRevisionsPage(_props: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ from?: string | string[]; to?: string | string[] }>;
}): Promise<null> {
  return null;
}
