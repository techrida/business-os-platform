import type { ContractDto } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { Table, Td, Th } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';

import { VERSION_STATUS_LABELS, VERSION_STATUS_TONES } from '../_lib/model';

/** Every version of the contract, newest first, with the current one marked. */
export function VersionList({
  versions,
  currentId,
}: {
  versions: ContractDto['versions'];
  currentId: string;
}) {
  return (
    <Table caption="Versions" minWidth={420}>
      <thead>
        <tr>
          <Th>Version</Th>
          <Th>Status</Th>
          <Th>Created</Th>
        </tr>
      </thead>
      <tbody>
        {versions.map((v) => (
          <tr key={v.id}>
            <Td>
              {v.versionNo}
              {v.id === currentId ? ' (current)' : ''}
            </Td>
            <Td>
              <Badge tone={VERSION_STATUS_TONES[v.status]}>{VERSION_STATUS_LABELS[v.status]}</Badge>
            </Td>
            <Td>
              <time dateTime={v.createdAt}>{when(v.createdAt, 'datetime')}</time>
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
