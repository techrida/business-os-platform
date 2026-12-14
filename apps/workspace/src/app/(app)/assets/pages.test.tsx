import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { FixedAssetDto } from '@bos/contracts';
import { AssetTable } from './_components/asset-table';
const row = {
  id: '6c5c571a-6fb4-46ba-9c8b-a41650e9e122',
  number: 'FA-2083-001',
  seq: 1,
  fiscalYear: '2083/84',
  name: 'Laptop',
  assetClassId: '6c5c571a-6fb4-46ba-9c8b-a41650e9e122',
  acquiredOn: '2026-04-14',
  inServiceOn: null,
  cost: '120.00',
  status: 'draft',
  purchaseOrderLineId: null,
  receiptLineId: null,
  receiptSerialId: null,
  vendorBillLineId: null,
  serialNo: null,
  location: null,
  costCenterId: null,
  projectId: null,
  openingAccumulated: '0.00',
  disposedOn: null,
  version: 1,
  createdAt: '2026-04-14T00:00:00.000Z',
  updatedAt: '2026-04-14T00:00:00.000Z',
  assetClassName: 'Computers',
  assetClassIsExample: true,
  accumulatedNpr: '0.00',
  netBookValueNpr: '120.00',
  holderLabel: null,
} satisfies FixedAssetDto;
describe('asset register page content', () => {
  it('shows register columns and links each number to detail', () => {
    const html = renderToStaticMarkup(<AssetTable items={[row]} />);
    expect(html).toContain('FA-2083-001');
    expect(html).toContain('href="/assets/6c5c571a-6fb4-46ba-9c8b-a41650e9e122"');
    expect(html).toContain('Net value');
    expect(html).toContain('Draft');
  });
});
