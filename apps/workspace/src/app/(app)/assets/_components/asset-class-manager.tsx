'use client';
import { useActionState } from 'react';
import type { AssetClassDto } from '@bos/contracts';
import { Button } from '@/components/ui/button';
import { ExampleBadge } from '@/components/ui/example-badge';
import { Field } from '@/components/ui/field';
import { Select } from '@/components/ui/select';
import { Table, Th, Td } from '@/components/ui/table';
import {
  createAssetClassAction,
  retireAssetClassAction,
  updateAssetClassAction,
} from '../classes/actions';
import type { ActionState } from '../_lib/model';
function AddForm() {
  const [s, act, p] = useActionState(createAssetClassAction, { status: 'idle' } as ActionState);
  return (
    <form action={act} noValidate>
      <h2>Add asset class</h2>
      <Field label="Name">{(c) => <input {...c} name="name" required />}</Field>
      <Field label="Method">
        {(c) => (
          <Select {...c} name="method" defaultValue="straight_line">
            <option value="straight_line">Straight line</option>
            <option value="diminishing_balance">Diminishing balance</option>
            <option value="none">No depreciation</option>
          </Select>
        )}
      </Field>
      <Field label="Useful life (months)" optional>
        {(c) => <input {...c} name="usefulLifeMonths" inputMode="numeric" />}
      </Field>
      <Field label="Yearly rate (%)" optional>
        {(c) => <input {...c} name="ratePct" inputMode="decimal" />}
      </Field>
      <Field label="Residual value (%)">
        {(c) => <input {...c} name="residualPct" defaultValue="0" inputMode="decimal" />}
      </Field>
      {s.status === 'error' ? <p role="alert">{s.message}</p> : null}
      <Button type="submit" disabled={p}>
        Add class
      </Button>
    </form>
  );
}
export function AssetClassManager({
  classes,
  canWrite,
}: {
  classes: AssetClassDto[];
  canWrite: boolean;
}) {
  return (
    <>
      {canWrite ? <AddForm /> : null}
      <Table caption="Asset classes" minWidth={850}>
        <thead>
          <tr>
            <Th>Name</Th>
            <Th>Method</Th>
            <Th>Rate or life</Th>
            <Th>Residual</Th>
            <Th>Accounts</Th>
            <Th>Assets</Th>
            <Th>Status</Th>
          </tr>
        </thead>
        <tbody>
          {classes.map((c) => (
            <tr key={c.id}>
              <Td>
                {c.name} <ExampleBadge reviewed={!c.isExample} />
              </Td>
              <Td>
                {c.method === 'straight_line'
                  ? 'Straight line'
                  : c.method === 'diminishing_balance'
                    ? 'Diminishing balance'
                    : 'No depreciation'}
              </Td>
              <Td>
                {c.usefulLifeMonths
                  ? `${c.usefulLifeMonths} months`
                  : c.rateBp
                    ? `${c.rateBp / 100}% a year`
                    : '—'}
              </Td>
              <Td>{c.residualPct}%</Td>
              <Td>{c.linked ? 'Linked' : 'Not linked'}</Td>
              <Td>{c.assetCount}</Td>
              <Td>
                {c.status === 'active' ? 'Active' : 'Retired'}
                {canWrite && c.status === 'active' ? <ClassActions row={c} /> : null}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </>
  );
}

function ClassActions({ row: c }: { row: AssetClassDto }) {
  const [updateState, update, pending] = useActionState(updateAssetClassAction, {
    status: 'idle',
  } as ActionState);
  const [retireState, retire, retiring] = useActionState(retireAssetClassAction, {
    status: 'idle',
  } as ActionState);
  return (
    <details>
      <summary>Actions</summary>
      <form action={update} noValidate>
        <input type="hidden" name="id" value={c.id} />
        <input type="hidden" name="expectedVersion" value={c.version} />
        <label>
          Name
          <input name="name" defaultValue={c.name} />
        </label>
        <label>
          Method
          <Select name="method" defaultValue={c.method}>
            <option value="straight_line">Straight line</option>
            <option value="diminishing_balance">Diminishing balance</option>
            <option value="none">No depreciation</option>
          </Select>
        </label>
        <label>
          Useful life months
          <input name="usefulLifeMonths" defaultValue={c.usefulLifeMonths ?? ''} />
        </label>
        <label>
          Yearly rate %
          <input name="ratePct" defaultValue={c.rateBp === null ? '' : String(c.rateBp / 100)} />
        </label>
        <label>
          Residual %<input name="residualPct" defaultValue={c.residualPct} />
        </label>
        {updateState.status === 'error' ? <p role="alert">{updateState.message}</p> : null}
        <Button type="submit" variant="secondary" disabled={pending}>
          Save
        </Button>
      </form>
      <form action={retire} noValidate>
        <input type="hidden" name="id" value={c.id} />
        <input type="hidden" name="expectedVersion" value={c.version} />
        {retireState.status === 'error' ? <p role="alert">{retireState.message}</p> : null}
        <Button type="submit" variant="secondary" disabled={retiring}>
          Retire
        </Button>
      </form>
    </details>
  );
}
