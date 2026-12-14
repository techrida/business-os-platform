import Link from 'next/link';
import type { FixedAssetDto } from '@bos/contracts';
import { Badge } from '@/components/ui/badge';
import { Table, Th, Td } from '@/components/ui/table';
import { money } from '@/lib/kernel-format';
const label = { draft: 'Draft', active: 'In use', disposed: 'Disposed' } as const;
export function AssetTable({ items }: { items: FixedAssetDto[] }) {
  return (
    <Table caption="Fixed assets" minWidth={780}>
      <thead>
        <tr>
          <Th>Number</Th>
          <Th>Name</Th>
          <Th>Class</Th>
          <Th align="end">Cost</Th>
          <Th align="end">Net value</Th>
          <Th>Holder</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((a) => (
          <tr key={a.id}>
            <Td>
              <Link href={`/assets/${a.id}`}>{a.number}</Link>
            </Td>
            <Td>{a.name}</Td>
            <Td>{a.assetClassName}</Td>
            <Td align="end">{money(a.cost, 'NPR')}</Td>
            <Td align="end">{money(a.netBookValueNpr, 'NPR')}</Td>
            <Td>{a.holderLabel ?? '—'}</Td>
            <Td>
              <Badge tone={a.status === 'active' ? 'success' : 'neutral'}>{label[a.status]}</Badge>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
