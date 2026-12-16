import type {
  PayrollComponentCalc,
  PayrollComponentDto,
  PayrollComponentKind,
  PayrollComponentVersionDto,
} from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { Disclosure } from '@/components/ui/disclosure';
import { RecordHistoryLink } from '@/components/ui/record-history-link';
import { Table, Td, Th } from '@/components/ui/table';
import { when } from '@/lib/kernel-format';

import { nameValueLines } from '../../_lib/params';
import { ComponentEditDialog } from './component-edit-dialog';
import { ComponentVersionDialog } from './component-version-dialog';

const KIND_LABELS: Record<PayrollComponentKind, string> = {
  earning: 'Earning',
  deduction: 'Deduction',
  employer_contribution: 'Employer contribution',
  recovery: 'Recovery',
};

const CALC_LABELS: Record<PayrollComponentCalc, string> = {
  fixed: 'Fixed amount',
  formula: 'Formula',
  input: 'Monthly input',
  table: 'Band table',
};

function EarlierVersions({ versions }: { versions: PayrollComponentVersionDto[] }) {
  return (
    <Disclosure title={`Earlier versions (${versions.length})`}>
      <div style={{ display: 'grid', gap: 12 }}>
        {versions.map((version) => (
          <dl
            key={version.id}
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(80px, auto) 1fr',
              gap: '4px 12px',
              margin: 0,
            }}
          >
            <dt>From</dt>
            <dd>{when(version.effectiveFrom, 'date')}</dd>
            <dt>To</dt>
            <dd>{version.effectiveTo === null ? '—' : when(version.effectiveTo, 'date')}</dd>
            <dt>Formula</dt>
            <dd>{version.formula === null ? '—' : <code>{version.formula}</code>}</dd>
            <dt>Parameters</dt>
            <dd>{nameValueLines(version.params) === '' ? '—' : nameValueLines(version.params)}</dd>
            <dt>Sign-off</dt>
            <dd>
              {version.isExample ? (
                <Badge tone="warning">Example</Badge>
              ) : (
                <Badge tone="success">Signed off</Badge>
              )}
            </dd>
          </dl>
        ))}
      </div>
    </Disclosure>
  );
}

export function ComponentTable({
  components,
  writer,
  can,
}: {
  components: PayrollComponentDto[];
  writer: boolean;
  can: (permission: string) => boolean;
}) {
  const columns = writer ? 10 : 9;
  return (
    <Table caption="Payroll components" minWidth={writer ? 1080 : 940}>
      <thead>
        <tr>
          <Th>Code</Th>
          <Th>Name</Th>
          <Th>Kind</Th>
          <Th>Worked out by</Th>
          <Th>Current formula</Th>
          <Th>From</Th>
          <Th>Ledger links</Th>
          <Th>Status</Th>
          {writer ? <Th>Actions</Th> : null}
        </tr>
      </thead>
      <tbody>
        {components.map((component) => {
          const open = component.versions[0];
          return (
            <FragmentRow
              key={component.id}
              component={component}
              open={open}
              writer={writer}
              can={can}
              columns={columns}
            />
          );
        })}
      </tbody>
    </Table>
  );
}

function FragmentRow({
  component,
  open,
  writer,
  can,
  columns,
}: {
  component: PayrollComponentDto;
  open: PayrollComponentVersionDto | undefined;
  writer: boolean;
  can: (permission: string) => boolean;
  columns: number;
}) {
  const earlier = component.versions.slice(1);
  return (
    <>
      <tr>
        <Td>
          <code>{component.code}</code>
        </Td>
        <Td>{component.name}</Td>
        <Td>{KIND_LABELS[component.kind]}</Td>
        <Td>{CALC_LABELS[component.calc]}</Td>
        <Td>
          {open?.formula ? <code>{open.formula}</code> : '—'}
          {open?.isExample ? (
            <>
              {' '}
              <Badge tone="warning">Example</Badge>
            </>
          ) : null}
        </Td>
        <Td>{open ? when(open.effectiveFrom, 'date') : '—'}</Td>
        <Td>
          {component.linked ? (
            <Badge tone="success">Linked</Badge>
          ) : (
            <Badge tone="neutral">Not linked</Badge>
          )}
        </Td>
        <Td>
          {component.status === 'active' ? 'Active' : 'Retired'}{' '}
          <RecordHistoryLink entityType="payroll_components" entityId={component.id} can={can} />
        </Td>
        {writer ? (
          <Td>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <ComponentVersionDialog component={component} />
              <ComponentEditDialog component={component} />
            </div>
          </Td>
        ) : null}
      </tr>
      {earlier.length > 0 ? (
        <tr>
          <Td colSpan={columns}>
            <EarlierVersions versions={earlier} />
          </Td>
        </tr>
      ) : null}
    </>
  );
}
