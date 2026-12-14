import type { ReactNode } from 'react';
import type { EmployeeDto, ManagerAssignmentDto, PositionAssignmentDto } from '@bos/contracts';
import { EMPLOYMENT_TYPE_LABELS } from '@/components/people/labels/people';
import { Panel, FactList } from '@/components/ui/panel';
import { Table, Th, Td } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';
import { endAssignmentAction } from '../actions';
import { CommandButton } from './command-button';

export function EmploymentTab({
  employee,
  positions,
  managers,
  canManage,
  editing,
  editForm,
}: {
  employee: EmployeeDto;
  positions: readonly PositionAssignmentDto[];
  managers: readonly ManagerAssignmentDto[];
  canManage: boolean;
  editing: boolean;
  editForm: ReactNode;
}) {
  if (editing) return <>{editForm}</>;
  const facts = [
    ['Employee number', employee.employeeNo],
    [
      'Employment type',
      employee.employmentType ? EMPLOYMENT_TYPE_LABELS[employee.employmentType] : null,
    ],
    ['Join date', employee.joinDate ? when(employee.joinDate, 'date') : null],
    ['Probation ends', employee.probationEndDate ? when(employee.probationEndDate, 'date') : null],
    ['Confirmed on', employee.confirmedOn ? when(employee.confirmedOn, 'date') : null],
    ['Exit date', employee.exitDate ? when(employee.exitDate, 'date') : null],
    ['Exit reason', employee.exitReason],
    ['Work email', employee.workEmail],
    ['Work phone', employee.workPhone],
  ] as const;
  return (
    <>
      <Panel title="Employment">
        <FactList
          facts={facts.map(([label, value]) => ({ key: label, label, value: value ?? '—' }))}
        />
      </Panel>
      <Panel title="Positions">
        <Table caption="Positions">
          <thead>
            <tr>
              <Th>Position</Th>
              <Th>From</Th>
              <Th>To</Th>
              {canManage ? <Th pinned>Action</Th> : null}
            </tr>
          </thead>
          <tbody>
            {positions.map((row) => (
              <tr key={row.id}>
                <Td>{row.positionTitle}</Td>
                <Td>{when(row.effectiveFrom, 'date')}</Td>
                <Td>{row.effectiveTo ? when(row.effectiveTo, 'date') : 'Current'}</Td>
                {canManage ? (
                  <Td pinned>
                    {row.effectiveTo === null ? (
                      <CommandButton
                        label="End"
                        action={endAssignmentAction}
                        fields={{
                          employeeId: employee.id,
                          which: 'position',
                          assignmentId: row.id,
                          expectedVersion: String(row.version),
                        }}
                      />
                    ) : null}
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <Panel title="Managers">
        <Table caption="Managers">
          <thead>
            <tr>
              <Th>Manager</Th>
              <Th>From</Th>
              <Th>To</Th>
              {canManage ? <Th pinned>Action</Th> : null}
            </tr>
          </thead>
          <tbody>
            {managers.map((row) => (
              <tr key={row.id}>
                <Td>{row.manager.displayName}</Td>
                <Td>{when(row.effectiveFrom, 'date')}</Td>
                <Td>{row.effectiveTo ? when(row.effectiveTo, 'date') : 'Current'}</Td>
                {canManage ? (
                  <Td pinned>
                    {row.effectiveTo === null ? (
                      <CommandButton
                        label="End"
                        action={endAssignmentAction}
                        fields={{
                          employeeId: employee.id,
                          which: 'manager',
                          assignmentId: row.id,
                          expectedVersion: String(row.version),
                        }}
                      />
                    ) : null}
                  </Td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </>
  );
}
