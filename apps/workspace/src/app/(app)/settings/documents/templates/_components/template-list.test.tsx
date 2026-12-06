import type { DocumentTemplateDto } from '@bos/contracts';
import {
  DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
} from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { TemplateList } from './template-list';

const base: DocumentTemplateDto = {
  id: '11111111-1111-4111-8111-111111111111',
  documentType: 'quotation',
  contractType: null,
  name: 'Standard quotation',
  status: 'published',
  layout: 'banded',
  blocks: [...DEFAULT_QUOTATION_TEMPLATE_BLOCKS],
  signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  isDefault: true,
  copiedFromId: null,
  publishedAt: '2026-12-01T00:00:00.000Z',
  publishedByName: 'Founder',
  retiredAt: null,
  wordingConfirmedAt: null,
  wordingConfirmedByName: null,
  version: 2,
  updatedAt: '2026-12-01T06:00:00.000Z',
};
const draft: DocumentTemplateDto = {
  ...base,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Copy of Standard quotation',
  status: 'draft',
  isDefault: false,
  publishedAt: null,
  publishedByName: null,
  version: 1,
};
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

it('shows the library columns, chips and the empty state', () => {
  const html = renderToStaticMarkup(
    <TemplateList templates={[base, draft]} documentType="quotation" />,
  );
  const headers = [...html.matchAll(/<th(?:\s[^>]*)?>(.*?)<\/th>/g)].map((m) => m[1]);
  expect(headers).toEqual(['Name', 'Document', 'Type', 'Status', 'Default', 'Last changed']);
  const rows = [...html.matchAll(/<tbody>(.*)<\/tbody>/g)][0]![1]!.split('</tr>');
  expect(text(rows[0]!)).toContain('|Standard quotation|Quotation|—|Published|Default|1 Dec 2026|');
  expect(text(rows[1]!)).toContain('|Copy of Standard quotation|Quotation|—|Draft|1 Dec 2026|');
  expect(html).toContain(`href="/settings/documents/templates/${base.id}"`);
  expect(html).toMatch(/<a(?=[^>]*aria-current="page")[^>]*>Quotation<\/a>/);

  const empty = renderToStaticMarkup(<TemplateList templates={[]} documentType="contract" />);
  expect(empty).toContain('No templates yet.');
  expect(empty).toMatch(/<a(?=[^>]*aria-current="page")[^>]*>Contract<\/a>/);
});
