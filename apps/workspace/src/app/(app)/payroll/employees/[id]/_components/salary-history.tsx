import type { EmployeeSalaryDto, EmployeeSalaryHistoryDto } from '@bos/contracts';
import { Dec } from '@bos/money-rules';
import { Fragment } from 'react';

import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';

interface NamedComponent {
  id: string;
  code: string;
  name: string;
}

function componentLabel(components: readonly NamedComponent[], componentId: string): string {
  const component = components.find((item) => item.id === componentId);
  if (component === undefined) return componentId;
  const label = `${component.code} ${component.name}`.trim();
  return label === '' ? componentId : label;
}

function statusLabel(status: EmployeeSalaryDto['status']): string {
  return {
    pending_approval: 'Waiting for approval',
    active: 'Active',
    rejected: 'Rejected',
    superseded: 'Superseded',
  }[status];
}

function AmountsTable({
  amounts,
  components,
}: {
  amounts: EmployeeSalaryDto['amounts'];
  components: readonly NamedComponent[];
}) {
  const total = amounts.reduce((sum, line) => sum.plus(new Dec(line.amount)), new Dec(0));
  return (
    <Table caption="Salary amounts" minWidth={320}>
      <thead>
        <tr>
          <Th>Component</Th>
          <Th align="end">Amount (NPR)</Th>
        </tr>
      </thead>
      <tbody>
        {amounts.map((line) => (
          <tr key={line.componentId}>
            <Td>{componentLabel(components, line.componentId)}</Td>
            <Td align="end">{line.amount}</Td>
          </tr>
        ))}
        <tr>
          <Td>
            <strong>Total</strong>
          </Td>
          <Td align="end">{total.toFixed(2)}</Td>
        </tr>
      </tbody>
    </Table>
  );
}

export function SalaryHistory({
  salary,
  components,
}: {
  salary: EmployeeSalaryHistoryDto;
  components: readonly NamedComponent[];
}) {
  const { current, pending, history } = salary;
  return (
    <div style={{ display: 'grid', gap: 20 }}>
      <Panel title="Current salary">
        {current === null ? (
          <p>No salary yet.</p>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            <p>In force from {current.effectiveFrom}</p>
            <p>Structure {current.structureName}</p>
            <AmountsTable amounts={current.amounts} components={components} />
          </div>
        )}
      </Panel>
      {pending !== null ? (
        <Panel title="Waiting for approval">
          <div style={{ display: 'grid', gap: 12 }}>
            <p>From {pending.effectiveFrom}</p>
            <p>Asked by {pending.requestedByName}</p>
            <AmountsTable amounts={pending.amounts} components={components} />
          </div>
        </Panel>
      ) : null}
      <Panel title="History">
        {history.length === 0 ? (
          <p>No earlier salaries.</p>
        ) : (
          <Table caption="Salary history" minWidth={640}>
            <thead>
              <tr>
                <Th>From</Th>
                <Th>To</Th>
                <Th>Structure</Th>
                <Th>Status</Th>
                <Th>Asked by</Th>
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <Fragment key={row.id}>
                  <tr>
                    <Td>{row.effectiveFrom}</Td>
                    <Td>{row.effectiveTo ?? '-'}</Td>
                    <Td>{row.structureName}</Td>
                    <Td>{statusLabel(row.status)}</Td>
                    <Td>{row.requestedByName}</Td>
                  </tr>
                  <tr>
                    <Td colSpan={5}>
                      <details>
                        <summary>Amounts</summary>
                        <AmountsTable amounts={row.amounts} components={components} />
                      </details>
                    </Td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </div>
  );
}
