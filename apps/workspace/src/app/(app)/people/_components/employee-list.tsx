import Link from 'next/link';

import type { EmployeeListItemDto } from '@bos/contracts';
import { Badge } from '@/components/ui/badge';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { EMPLOYEE_STATUS_LABELS } from '@/components/people/labels/people';
import { STATUS_TONE } from '../_lib/model';

export function EmployeeList({
  items,
  caption,
}: {
  items: readonly EmployeeListItemDto[];
  caption: string;
}) {
  return (
    <Table caption={caption} minWidth={760}>
      <thead>
        <tr>
          <Th>No.</Th>
          <Th>Name</Th>
          <Th>Position</Th>
          <Th>Department</Th>
          <Th>Manager</Th>
          <Th pinned>Status</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((employee) => (
          <tr key={employee.id}>
            <Td nowrap>{employee.employeeNo ?? ''}</Td>
            <Td>
              <CellTitle
                title={
                  <Link href={`/people/${encodeURIComponent(employee.id)}`}>
                    {employee.displayName}
                  </Link>
                }
              />
            </Td>
            <Td>{employee.positionTitle ?? ''}</Td>
            <Td>{employee.departmentName ?? ''}</Td>
            <Td>{employee.manager?.displayName ?? ''}</Td>
            <Td pinned>
              {employee.status ? (
                <Badge tone={STATUS_TONE[employee.status]}>
                  {EMPLOYEE_STATUS_LABELS[employee.status]}
                </Badge>
              ) : null}
            </Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
