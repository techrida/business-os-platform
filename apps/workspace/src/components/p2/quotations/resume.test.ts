import type { QuotationListItem } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  editQuotationHref,
  newQuotationHref,
  opportunityDraftsHref,
  opportunityQuotationsHref,
  quotationEntryFor,
} from './resume';

const OPP = '3f1d2c3b-0d52-4d1e-9d8a-4f6c7a5e4a5f';
const row = (id: string, over: Partial<QuotationListItem> = {}): QuotationListItem =>
  ({ id, number: `QT-${id}`, status: 'draft', canEdit: true, ...over }) as QuotationListItem;

describe('quotationEntryFor', () => {
  const editable = (...ids: string[]) => ({
    items: ids.slice(0, 2).map((id) => row(id)),
    total: ids.length,
  });

  it('starts a new quotation when the caller may edit none of them', () => {
    expect(quotationEntryFor(editable())).toEqual({ kind: 'new' });
  });

  it('resumes the one editable quotation instead of starting a second', () => {
    expect(quotationEntryFor(editable('a'))).toEqual({
      kind: 'resume',
      quotationId: 'a',
      number: 'QT-a',
    });
  });

  it('asks the person to choose when several are editable, counting all of them', () => {
    expect(quotationEntryFor(editable('a', 'b', 'c'))).toEqual({ kind: 'choose', count: 3 });
  });
});

describe('quotation links', () => {
  it('builds the editor, the filtered list and the new-quotation URLs', () => {
    expect(editQuotationHref('a/b')).toBe('/quotations/a%2Fb/edit');
    expect(opportunityQuotationsHref(OPP)).toBe(`/quotations?opportunityId=${OPP}`);
    expect(opportunityDraftsHref(OPP)).toBe(
      `/quotations?opportunityId=${OPP}&status=draft&status=returned`,
    );
    expect(newQuotationHref(OPP)).toBe(`/quotations/new?opportunityId=${OPP}`);
    expect(newQuotationHref(OPP, { another: true })).toBe(
      `/quotations/new?opportunityId=${OPP}&another=1`,
    );
  });
});
